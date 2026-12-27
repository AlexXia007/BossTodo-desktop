param(
    [Parameter(Mandatory = $true)][int]$ListenPort,
    [int]$TargetPort = 443,
    [Parameter(Mandatory = $true)][int]$LifetimeProcessId
)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
public static class BossTodoAdminProxy {
    public static void Dispatch(TcpClient downstream, int targetPort) {
        ThreadPool.QueueUserWorkItem(delegate { Handle(downstream, targetPort); });
    }
    public static void Handle(TcpClient downstream, int targetPort) {
        using (downstream) {
            try {
                downstream.ReceiveTimeout = 10000;
                NetworkStream incoming = downstream.GetStream();
                MemoryStream header = new MemoryStream();
                int tail = 0;
                while (header.Length < 8192) {
                    int value = incoming.ReadByte();
                    if (value < 0) return;
                    header.WriteByte((byte)value);
                    tail = (tail << 8) | value;
                    if (tail == 0x0d0a0d0a) break;
                }
                string line = Encoding.ASCII.GetString(header.ToArray()).Split('\n')[0].Trim();
                if (!line.Equals("CONNECT ai.zhongcaowa.cn:443 HTTP/1.1", StringComparison.OrdinalIgnoreCase)) {
                    byte[] denied = Encoding.ASCII.GetBytes("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
                    incoming.Write(denied, 0, denied.Length);
                    return;
                }
                using (TcpClient upstream = new TcpClient()) {
                    upstream.Connect(IPAddress.Loopback, targetPort);
                    NetworkStream outgoing = upstream.GetStream();
                    byte[] ready = Encoding.ASCII.GetBytes("HTTP/1.1 200 Connection Established\r\n\r\n");
                    incoming.Write(ready, 0, ready.Length);
                    downstream.ReceiveTimeout = 0;
                    Task.WaitAny(incoming.CopyToAsync(outgoing), outgoing.CopyToAsync(incoming));
                }
            } catch (IOException) { } catch (SocketException) { }
        }
    }
}
'@
$listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, $ListenPort)
$listener.Start()
try {
    while (Get-Process -Id $LifetimeProcessId -ErrorAction SilentlyContinue) {
        if ($listener.Pending()) {
            $client = $listener.AcceptTcpClient()
            # Dispatch in C# because PowerShell delegates require a runspace.
            [BossTodoAdminProxy]::Dispatch($client, $TargetPort)
        } else { Start-Sleep -Milliseconds 100 }
    }
} finally { $listener.Stop() }
