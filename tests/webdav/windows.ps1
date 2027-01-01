# Independent OS capability checks. No app profile, stored secrets or system trust changes.
param([ValidateSet('All','Trust','Cancel','Prompt')] [string]$Case = 'All')
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Net;
using System.Net.Security;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Threading;
using System.Threading.Tasks;
using System.Runtime.InteropServices;
using System.Text;
public static class DavProbe {
  [DllImport("winhttp.dll",CharSet=CharSet.Unicode,SetLastError=true)]
  static extern IntPtr WinHttpOpen(string agent,int access,string proxy,string bypass,uint flags);
  [DllImport("winhttp.dll",CharSet=CharSet.Unicode,SetLastError=true)]
  static extern IntPtr WinHttpConnect(IntPtr session,string host,ushort port,int reserved);
  [DllImport("winhttp.dll",CharSet=CharSet.Unicode,SetLastError=true)]
  static extern IntPtr WinHttpOpenRequest(IntPtr connection,string verb,string path,string version,
      string referer,IntPtr types,int flags);
  [DllImport("winhttp.dll",SetLastError=true)]
  static extern bool WinHttpSendRequest(IntPtr request,IntPtr headers,int count,IntPtr body,
      int length,int total,IntPtr context);
  [DllImport("winhttp.dll",SetLastError=true)]
  static extern bool WinHttpCloseHandle(IntPtr handle);

  delegate void Notify(IntPtr handle, IntPtr context, uint status, IntPtr info, uint size);
  static readonly Notify callback=(h,c,s,i,n)=>{};
  [DllImport("winhttp.dll",SetLastError=true)]
  static extern IntPtr WinHttpSetStatusCallback(IntPtr session,Notify cb,uint flags,IntPtr reserved);
  static readonly ManualResetEventSlim hello = new ManualResetEventSlim();
  public static void Cancel(ushort port) {
    var session=WinHttpOpen("OMV-isolated",1,null,null,0x10000000);
    IntPtr connection=IntPtr.Zero,request=IntPtr.Zero;
    try {
      if (WinHttpSetStatusCallback(session,callback,0xffffffff,IntPtr.Zero)==new IntPtr(-1))
        throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
      connection=WinHttpConnect(session,"127.0.0.1",port,0);
      request=WinHttpOpenRequest(connection,"GET","/probe",null,null,IntPtr.Zero,0x800000);
      if (request==IntPtr.Zero || !WinHttpSendRequest(request,IntPtr.Zero,0,IntPtr.Zero,0,0,IntPtr.Zero))
        throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
      if (!hello.Wait(5000)) throw new Exception("Handshake did not start");
    } finally {
      if(request!=IntPtr.Zero) WinHttpCloseHandle(request);
      if(connection!=IntPtr.Zero) WinHttpCloseHandle(connection);
      if(session!=IntPtr.Zero) WinHttpCloseHandle(session);
    }
  }
  public static async Task RejectOrCancel(TcpListener listener, bool cancel) {
    using var tcp = await listener.AcceptTcpClientAsync().WaitAsync(TimeSpan.FromSeconds(8));
    using var ssl = new SslStream(tcp.GetStream());
    if (cancel) {
      var buf = new byte[1024];
      if (await tcp.GetStream().ReadAsync(buf).AsTask().WaitAsync(TimeSpan.FromSeconds(5)) == 0)
        throw new Exception("Missing client hello");
      hello.Set();
      try {
        while (await tcp.GetStream().ReadAsync(buf).AsTask().WaitAsync(TimeSpan.FromSeconds(2)) != 0) {}
      } catch (IOException) { /* client reset */ }
      return;
    }
    using var key = RSA.Create(2048);
    var req = new CertificateRequest("CN=localhost",key,HashAlgorithmName.SHA256,RSASignaturePadding.Pkcs1);
    var names = new SubjectAlternativeNameBuilder();
    names.AddIpAddress(IPAddress.Loopback);
    req.CertificateExtensions.Add(names.Build());
    using var generated = req.CreateSelfSigned(DateTimeOffset.UtcNow.AddMinutes(-1),DateTimeOffset.UtcNow.AddHours(1));
    // Schannel requires a named key container. Import without PersistKeySet.
    using var cert = X509CertificateLoader.LoadPkcs12(generated.Export(X509ContentType.Pfx), (string)null);
    try {
      await ssl.AuthenticateAsServerAsync(cert).WaitAsync(TimeSpan.FromSeconds(5));
      Console.WriteLine(ssl.SslProtocol);
      if (await ssl.ReadAsync(new byte[1]).AsTask().WaitAsync(TimeSpan.FromSeconds(5)) > 0)
        throw new Exception("Unexpected request");
    } catch (System.Security.Authentication.AuthenticationException ex) {Console.WriteLine(ex.Message);}
      catch (IOException ex) {Console.WriteLine(ex.Message);}
  }

  [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]
  struct Info { public int size; public IntPtr owner; public string message,title; public IntPtr banner; }
  [DllImport("credui.dll",CharSet=CharSet.Unicode)]
  static extern int CredUIPromptForCredentialsW(ref Info info,string target,IntPtr reserved,int err,
    StringBuilder user,int ulen,StringBuilder password,int plen,ref int save,int flags);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)]
  static extern int GetWindowTextW(IntPtr hwnd,StringBuilder text,int capacity);
  [DllImport("user32.dll")] static extern bool PostMessageW(IntPtr hwnd,int message,IntPtr w,IntPtr l);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  delegate bool Visit(IntPtr hwnd,IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumThreadWindows(uint tid,Visit callback,IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr hwnd,Visit callback,IntPtr data);
  [DllImport("user32.dll")] static extern int GetWindowLongW(IntPtr hwnd,int index);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)]
  static extern int GetClassNameW(IntPtr hwnd,StringBuilder name,int capacity);
  public static void CancelPrompt() {
    string id = "OMV-DAV-" + Guid.NewGuid().ToString("N");
    var info = new Info {size=Marshal.SizeOf<Info>(), title=id, message="M4.0 自动取消测试，请勿输入信息"};
    uint tid=GetCurrentThreadId();
    bool masked=false,closed=false;
    var task=Task.Run(()=>{
      for (int n=0;n<100 && !closed;n++) {
        Thread.Sleep(100);
        EnumThreadWindows(tid,(window,arg)=>{
          var name=new StringBuilder(256);
          GetWindowTextW(window,name,256);
          if (!name.ToString().Contains(id)) return true;
          EnumChildWindows(window,(child,data)=>{
            var cls=new StringBuilder(64);
            GetClassNameW(child,cls,64);
            if (cls.ToString()=="Edit" && (GetWindowLongW(child,-16)&32)!=0) masked=true;
            return true;
          },IntPtr.Zero);
          if (masked || n>40) closed=PostMessageW(window,16,IntPtr.Zero,IntPtr.Zero);
          return !closed;
        },IntPtr.Zero);
      }
    });
    int save=0;
    // GENERIC_CREDENTIALS | ALWAYS_SHOW_UI | DO_NOT_PERSIST. Never read the input buffers.
    int rc=CredUIPromptForCredentialsW(ref info,id,IntPtr.Zero,0,new StringBuilder(514),514,
      new StringBuilder(256),256,ref save,0x40000|0x80|0x02);
    task.Wait();
    if (rc!=1223 || save!=0 || !masked || !closed)
      throw new Exception($"Prompt result={rc}, masked={masked}, closed={closed}");
  }
}
'@
if ($Case -ne 'Prompt') {
  foreach ($cancel in $false,$true) {
    if (($cancel -and $Case -eq 'Trust') -or (!$cancel -and $Case -eq 'Cancel')) { continue }
    $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0)
    $listener.Start()
    try {
      $task = [DavProbe]::RejectOrCancel($listener,$cancel)
      if ($cancel) {
        [DavProbe]::Cancel($listener.LocalEndpoint.Port)
      } else {
        $client = New-Object -ComObject WinHttp.WinHttpRequest.5.1
        $client.Open('GET',"https://127.0.0.1:$($listener.LocalEndpoint.Port)/probe",$false)
        $client.SetProxy(1)
        $client.Option(4) = 0
        $client.SetTimeouts(5000,5000,5000,5000)
        try { $client.Send(); throw 'Unexpected certificate acceptance' }
        catch {
          $code = $_.Exception.GetBaseException().HResult -band 65535
          if ($code -notin 12045,12175) { throw "WinHTTP code $code, server $($task.Status) $($task.Exception)" }
          Write-Output "WinHTTP rejected private issuer ($code)"
        }
      }
      $null = $task.GetAwaiter().GetResult()
      if ($cancel) { Write-Output 'WinHTTP abort observed by loopback server' }
    } finally { $listener.Stop() }
  }
}
if ($Case -in 'All','Prompt') {
  [DavProbe]::CancelPrompt()
  Write-Output 'CredUI masked, cancelled, save disabled'
}
