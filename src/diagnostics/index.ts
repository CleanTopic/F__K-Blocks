import { constants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import path from 'node:path';
import type { CheckResult, Installation, InspectionReport } from '../shared/contracts';
import { inspectWindows } from './windows';
import { buildLuaInitArgs } from '../engine/index';
import { DIAGNOSTIC_TIMEOUT_MS } from '../shared/config';

const RECOVERY = 'Для восстановления переустановите приложение.';

class DiagnosticTimeout extends Error {}

function fileError(error: unknown, object: 'file' | 'directory' = 'file'): Pick<CheckResult, 'status' | 'message'> {
  const name = object === 'file' ? 'Файл встроенного комплекта' : 'Каталог встроенного комплекта';
  if (error instanceof DiagnosticTimeout)
    return {
      status: 'unknown',
      message: 'Проверка встроенного комплекта превысила время ожидания. Повторите проверку.',
    };
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (code === 'ENOENT' || code === 'ENOTDIR') return { status: 'failed', message: `${name} отсутствует. ${RECOVERY}` };
  if (code === 'EACCES' || code === 'EPERM')
    return { status: 'failed', message: `Доступ к встроенному комплекту запрещён. ${RECOVERY}` };
  return {
    status: 'unknown',
    message: `Не удалось определить состояние встроенного комплекта. Повторите проверку. Если ошибка сохраняется, ${RECOVERY.toLowerCase()}`,
  };
}

async function bounded<T>(operation: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new DiagnosticTimeout()), DIAGNOSTIC_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function checkFile(id: string, label: string, filePath: string | null): Promise<CheckResult> {
  if (!filePath) return { id, label, status: 'failed', message: `Файл встроенного комплекта не найден. ${RECOVERY}` };
  if (!path.isAbsolute(filePath))
    return {
      id,
      label,
      status: 'failed',
      path: filePath,
      message: `Недопустимый путь к файлу встроенного комплекта. ${RECOVERY}`,
    };
  try {
    const info = await bounded(stat(filePath));
    if (!info.isFile())
      return {
        id,
        label,
        status: 'failed',
        path: filePath,
        message: `Вместо файла обнаружена папка или другой объект. ${RECOVERY}`,
      };
    if (info.size === 0)
      return { id, label, status: 'failed', path: filePath, message: `Файл встроенного комплекта пуст. ${RECOVERY}` };
    await bounded(access(filePath, constants.R_OK));
    return { id, label, status: 'passed', path: filePath, message: 'Файл существует и доступен для чтения.' };
  } catch (error) {
    return { id, label, path: filePath, ...fileError(error) };
  }
}

export async function runDiagnostics(installation: Installation): Promise<InspectionReport> {
  const checks: CheckResult[] = [];
  if (!installation.root) {
    checks.push({
      id: 'installation',
      label: 'Встроенный комплект',
      status: 'failed',
      message: `Встроенный комплект zapret2 не найден. ${RECOVERY}`,
    });
  } else if (!path.isAbsolute(installation.root)) {
    checks.push({
      id: 'installation',
      label: 'Встроенный комплект',
      status: 'failed',
      path: installation.root,
      message: `Недопустимый путь к встроенному комплекту. ${RECOVERY}`,
    });
  } else {
    try {
      const info = await bounded(stat(installation.root));
      if (!info.isDirectory()) {
        checks.push({
          id: 'installation',
          label: 'Встроенный комплект',
          status: 'failed',
          path: installation.root,
          message: `Вместо каталога комплекта обнаружен другой объект. ${RECOVERY}`,
        });
      } else {
        await bounded(access(installation.root, constants.R_OK));
        checks.push({
          id: 'installation',
          label: 'Встроенный комплект',
          status: 'passed',
          path: installation.root,
          message: 'Каталог встроенного комплекта доступен для чтения.',
        });
      }
    } catch (error) {
      const failure = fileError(error, 'directory');
      checks.push({ id: 'installation', label: 'Встроенный комплект', path: installation.root, ...failure });
    }
  }
  checks.push(await checkFile('winws2', 'winws2.exe', installation.winws2Path));
  const coreLuaNames = [
    'zapret-lib.lua',
    'zapret-antidpi.lua',
    'zapret-auto.lua',
    'zapret-obfs.lua',
    'zapret-tests.lua',
    'zapret-pcap.lua',
  ];
  for (const name of coreLuaNames) {
    const file = installation.luaFiles.find((item) => {
      const base = path.basename(item).toLowerCase();
      return base === name || base === `${name}.gz`;
    });
    checks.push(await checkFile(`lua-required-${name}`, `Lua ${name}`, file ?? null));
  }
  // Only expose a complete, validated initialization sequence.
  const luaChecks = checks.filter((check) => check.id.startsWith('lua-required-'));
  const candidateArgs = buildLuaInitArgs(installation);
  const luaInitArgs =
    luaChecks.length === coreLuaNames.length &&
    luaChecks.every((check) => check.status === 'passed') &&
    candidateArgs.length === 2
      ? candidateArgs
      : [];
  checks.push({
    id: 'lua-init',
    label: 'Подготовка Lua',
    status: luaInitArgs.length === 2 ? 'passed' : 'failed',
    message:
      luaInitArgs.length === 2
        ? 'Пути библиотек подготовлены в штатном порядке. Движок не запускался.'
        : 'Полный набор Lua недоступен. Пути запуска не подготовлены.',
  });
  if (installation.luaFiles.length > 0) {
    // Limit the amount of user-visible output and filesystem work for unusual installations.
    const files = installation.luaFiles.slice(0, 100);
    const results = await Promise.all(
      files.map((file, index) => checkFile(`lua-${index}`, `Lua ${path.basename(file)}`, file)),
    );
    checks.push(...results);
    if (installation.luaFiles.length > files.length)
      checks.push({
        id: 'lua-limit',
        label: 'Остальные Lua-файлы',
        status: 'warning',
        message: 'Проверены первые 100 файлов. Остальные не проверены.',
      });
  }
  for (const name of ['cygwin1.dll', 'WinDivert.dll', 'WinDivert64.sys']) {
    const file = installation.root ? path.join(installation.root, name) : null;
    checks.push(await checkFile(`dependency-${name}`, name, file));
  }
  const windows = await inspectWindows();
  checks.push(
    ...windows.map((check): CheckResult => ({
      id: check.id,
      label: check.label,
      status:
        check.state === 'ok'
          ? 'passed'
          : check.state === 'skipped'
            ? 'skipped'
            : check.state === 'unknown'
              ? 'unknown'
              : 'warning',
      message: check.message,
    })),
  );
  checks.push({
    id: 'network',
    label: 'Доступность сервисов',
    status: 'skipped',
    message: 'Сетевая проверка не выполнялась. Локальная готовность не подтверждает доступ к сервисам.',
  });
  const status = !installation.root
    ? 'not-found'
    : checks.some((check) => check.status === 'failed')
      ? 'failed'
      : checks.some((check) => check.status === 'warning' || check.status === 'unknown')
        ? 'warning'
        : 'ready';
  return { installation, checks, status, luaInitArgs, checkedAt: new Date().toISOString() };
}
