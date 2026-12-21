// Windows x64 WFP. A dynamic session lives exactly as long as this helper's stdin.
// Soft permits apply only in our own sublayer. They cannot override a firewall or Cisco denial.
export const filterSource = String.raw`
using System;
using System.Net.NetworkInformation;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;

public static class CiscoFilter {
  [StructLayout(LayoutKind.Sequential)] struct Display {
    [MarshalAs(UnmanagedType.LPWStr)] public string name;
    public IntPtr description;
  }
  [StructLayout(LayoutKind.Sequential)] struct Blob { public uint size; public IntPtr data; }
  [StructLayout(LayoutKind.Sequential)] struct Session {
    public Guid key; public Display label; public uint flags, timeout, pid; public IntPtr sid, username; public int kernel;
  }
  [StructLayout(LayoutKind.Sequential)] struct SubLayer {
    public Guid key; public Display label; public uint flags; public IntPtr provider; public Blob data; public ushort weight;
  }
  [StructLayout(LayoutKind.Sequential)] struct Value {
    public uint type; public IntPtr data;
    public Value(uint t, IntPtr d){type=t;data=d;}
  }
  [StructLayout(LayoutKind.Sequential)] struct Condition {
    public Guid key; public uint match; public Value value;
    public Condition(string id, uint type, IntPtr data){key=new Guid(id);match=0;value=new Value(type,data);}
  }
  [StructLayout(LayoutKind.Sequential)] struct Filter {
    public Guid key; public Display label; public uint flags; public IntPtr provider; public Blob data;
    public Guid layer, sub; public Value weight; public uint count; public IntPtr conditions;
    public uint action; public Guid actionKey; public ulong context1, context2;
    public IntPtr reserved; public ulong id; public Value effective;
  }
  const string dll="fwpuclnt.dll";
  [DllImport(dll)] static extern uint FwpmEngineOpen0(IntPtr server,uint auth,IntPtr identity,ref Session session,out IntPtr engine);
  [DllImport(dll)] static extern uint FwpmEngineClose0(IntPtr engine);
  [DllImport(dll)] static extern uint FwpmTransactionBegin0(IntPtr engine,uint flags);
  [DllImport(dll)] static extern uint FwpmTransactionAbort0(IntPtr engine);
  [DllImport(dll)] static extern uint FwpmTransactionCommit0(IntPtr engine);
  [DllImport(dll)] static extern uint FwpmSubLayerAdd0(IntPtr engine,ref SubLayer sub,IntPtr security);
  [DllImport(dll)] static extern uint FwpmFilterAdd0(IntPtr engine,ref Filter filter,IntPtr security,out ulong id);
  [DllImport(dll,CharSet=CharSet.Unicode,ExactSpelling=true)] static extern uint FwpmGetAppIdFromFileName0(string path,out IntPtr appId);
  [DllImport(dll)] static extern void FwpmFreeMemory0(ref IntPtr p);
  [DllImport("iphlpapi.dll",CharSet=CharSet.Unicode,ExactSpelling=true)] static extern uint ConvertInterfaceAliasToLuid(string alias,out ulong luid);
  static void Check(uint code){if(code!=0)throw new InvalidOperationException(code.ToString("X8"));}

  static void Add(IntPtr engine,Guid layer,Guid sub,IntPtr luid,IntPtr user,string file){
    IntPtr app=IntPtr.Zero;
    Condition[] rows=new Condition[file==null?2:3];
    rows[0]=new Condition("4cd62a49-59c3-4969-b7f3-bda5d32890a4",4,luid);
    if(file!=null){
      Check(FwpmGetAppIdFromFileName0(file,out app));
      rows[1]=new Condition("d78e1e87-8644-4ea5-9437-d809ecefc971",12,app);
    }
    rows[rows.Length-1]=new Condition("af043a0a-b34d-4f86-979c-c90371af6e66",14,user);
    var pin=GCHandle.Alloc(rows,GCHandleType.Pinned);
    try {
      var f=new Filter();
      f.label.name="F__K Blocks Cisco isolation";
      f.layer=layer; f.sub=sub; f.count=(uint)rows.Length; f.conditions=pin.AddrOfPinnedObject();
      f.weight=new Value(1,new IntPtr(file==null?1:10));
      f.action=file==null?4097u:4098u;
      ulong id;
      if(engine!=IntPtr.Zero)Check(FwpmFilterAdd0(engine,ref f,IntPtr.Zero,out id));
    } finally {pin.Free(); if(app!=IntPtr.Zero)FwpmFreeMemory0(ref app);}
  }

  public static void Run(string alias,string[] files,bool validateOnly,bool verifyRegistration){
    if(IntPtr.Size!=8 || Marshal.SizeOf(typeof(Filter))!=200 || Marshal.SizeOf(typeof(Condition))!=40 ||
       Marshal.SizeOf(typeof(SubLayer))!=72 || Marshal.SizeOf(typeof(Session))!=72)throw new PlatformNotSupportedException();
    if(files==null || files.Length==0)throw new ArgumentException();
    bool valid=false;
    foreach(var nic in NetworkInterface.GetAllNetworkInterfaces()){
      if(nic.Name==alias && nic.OperationalStatus==OperationalStatus.Up &&
        (nic.Description.StartsWith("Cisco AnyConnect") || nic.Description.StartsWith("Cisco Secure Client")) &&
        nic.Description.Contains("Virtual"))valid=true;
    }
    if(!valid&&!validateOnly)throw new ArgumentException();
    ulong index; Check(ConvertInterfaceAliasToLuid(alias,out index));
    var sd=new RawSecurityDescriptor("O:SYG:SYD:(A;;0x1;;;"+WindowsIdentity.GetCurrent().User.Value+")");
    var bytes=new byte[sd.BinaryLength]; sd.GetBinaryForm(bytes,0);
    var data=GCHandle.Alloc(bytes,GCHandleType.Pinned);
    var user=GCHandle.Alloc(new Blob{size=(uint)bytes.Length,data=data.AddrOfPinnedObject()},GCHandleType.Pinned);
    var luid=GCHandle.Alloc(index,GCHandleType.Pinned);
    IntPtr engine=IntPtr.Zero;
    try {
      var sub=new SubLayer{key=Guid.NewGuid(),weight=100};
      sub.label.name="F__K Blocks Cisco isolation";
      if(!validateOnly || verifyRegistration){
        var session=new Session{flags=1,timeout=5000};
        Check(FwpmEngineOpen0(IntPtr.Zero,10,IntPtr.Zero,ref session,out engine));
        Check(FwpmTransactionBegin0(engine,0));
        Check(FwpmSubLayerAdd0(engine,ref sub,IntPtr.Zero));
      }
      foreach(var layer in new[]{new Guid("c38d57d1-05a7-4c33-904f-7fbceee60e82"),new Guid("4a72393b-319f-44bc-84c3-ba54dcb3b6b4")}){
        Add(engine,layer,sub.key,luid.AddrOfPinnedObject(),user.AddrOfPinnedObject(),null);
        foreach(var file in files)Add(engine,layer,sub.key,luid.AddrOfPinnedObject(),user.AddrOfPinnedObject(),file);
      }
      if(validateOnly && verifyRegistration)Check(FwpmTransactionAbort0(engine));
      if(!validateOnly){
        Check(FwpmTransactionCommit0(engine));
        Console.WriteLine("ready"); Console.Out.Flush();
        Console.ReadLine();
      }
    } finally {
      if(engine!=IntPtr.Zero)FwpmEngineClose0(engine);
      luid.Free(); user.Free(); data.Free();
    }
  }
}
`;
