using System;
using System.IO;
using System.Text;
using System.Diagnostics;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

internal static class Launcher {
  private static readonly string Root = AppDomain.CurrentDomain.BaseDirectory;
  private const string AppName = "ChatGPT（局域网共享）";
  private static string Quote(string s) {
    StringBuilder b = new StringBuilder("\"");
    int n = 0;
    foreach(char c in s) {
      if(c=='\\'){n++;continue;}
      if(c=='"')b.Append('\\',n*2+1);else b.Append('\\',n);
      n=0;b.Append(c);
    }
    return b.Append('\\',n*2).Append('"').ToString();
  }
  private static string Required(string path) {
    if(String.IsNullOrEmpty(path)||!Path.IsPathRooted(path)||path.StartsWith(@"\\")||!File.Exists(path))
      throw new IOException("找不到本机程序，请重新运行共享入口安装命令。");
    return Path.GetFullPath(path);
  }
  private static ProcessStartInfo Start(string path) {
    return new ProcessStartInfo(Required(path)){UseShellExecute=false,CreateNoWindow=true};
  }
#if DESKTOP
  private static string Package() {
    var ps=Start(Path.Combine(Environment.SystemDirectory,@"WindowsPowerShell\v1.0\powershell.exe"));
    ps.RedirectStandardOutput=true;
    ps.StandardOutputEncoding=new UTF8Encoding(false);
    ps.Arguments="-NoLogo -NoProfile -NonInteractive -Command "+Quote(
       "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); (Get-AppxPackage -Name OpenAI.Codex | Select-Object -First 1).InstallLocation");
    using(var p=Process.Start(ps)){
      if(!p.WaitForExit(15000))throw new IOException("读取桌面版安装位置超时。");
      var loc=p.StandardOutput.ReadToEnd().Trim();
      if(p.ExitCode!=0||!Path.IsPathRooted(loc)||!Path.GetFileName(loc).StartsWith("OpenAI.Codex_",StringComparison.OrdinalIgnoreCase))
        throw new IOException("请检查 Windows 的 ChatGPT 桌面版是否已安装。");
      return Path.Combine(loc,"app");
    }
  }
  private static bool Running(string exe) {
    foreach(var p in Process.GetProcessesByName(Path.GetFileNameWithoutExtension(exe))){
      using(p){
        try{if(p.SessionId==Process.GetCurrentProcess().SessionId&&String.Equals(p.MainModule.FileName,exe,StringComparison.OrdinalIgnoreCase))return true;}
        catch{}
      }
    }
    return false;
  }
  [STAThread]
  public static int Main(string[] args){
    try{
      string app=Package(),desktop=Required(Path.Combine(app,"ChatGPT.exe"));
      var psi=Start(desktop);
      psi.WorkingDirectory=app;
      psi.EnvironmentVariables["CODEX_CLI_PATH"]=Required(Path.Combine(Root,"CodexLanCli.exe"));
      psi.EnvironmentVariables["CODEX_LAN_DESKTOP_CLI"]=Required(Path.Combine(app,"resources","codex.exe"));
      if(args.Length==1&&args[0]=="--check")return 0;
      if(Running(desktop)){
        if(MessageBox.Show("ChatGPT 已在运行。请先保存工作，等任务结束后从托盘完全退出 ChatGPT，再点「确定」启动共享模式。",AppName,MessageBoxButtons.OKCancel,MessageBoxIcon.Information)!=DialogResult.OK)return 0;
        for(int n=0;n<40&&Running(desktop);n++)Thread.Sleep(250);
        if(Running(desktop))throw new IOException("旧进程仍在运行。请正常退出后再用这个入口启动。");
      }
      var launched=DateTime.UtcNow.AddSeconds(-1);
      using(var p=Process.Start(psi)){if(p==null)throw new IOException("无法启动 ChatGPT。");}
      for(int n=0;n<60;n++){
        Thread.Sleep(1000);
        string current=Path.Combine(Root,"current");
        if(File.Exists(current)&&File.GetLastWriteTimeUtc(current)>=launched){
          var name=File.ReadAllText(current);
          if(System.Text.RegularExpressions.Regex.IsMatch(name,@"^run-[A-Za-z0-9]{6}$")){
            string dir=Path.Combine(Root,name);
            if(Directory.Exists(dir)&&Directory.GetFileSystemEntries(dir,"app.sock").Length==1)return 0;
          }
        }
      }
      throw new IOException("未检测到本机共享接口。请进入 Codex 打开目标会话，在局域网面板检查「已连接共享进程」。");
    }catch(Exception e){
      if(args.Length==0)MessageBox.Show(e.Message,AppName,MessageBoxButtons.OK,MessageBoxIcon.Warning);
      return 1;
    }
  }
#else
  private static async Task Forward(Stream src,Stream dest,bool close){
    try{
      var buf=new byte[32768];
      int bytes;
      while((bytes=await src.ReadAsync(buf,0,buf.Length))>0){
        await dest.WriteAsync(buf,0,bytes);await dest.FlushAsync();
      }
    }
    catch(IOException){}catch(ObjectDisposedException){}
    finally{if(close)dest.Close();}
  }
  public static int Main(string[] args){
    try{
      string cli=Required(Environment.GetEnvironmentVariable("CODEX_LAN_DESKTOP_CLI"));
      bool server=Array.IndexOf(args,"app-server")>=0;
      var psi=Start(server?File.ReadAllText(Path.Combine(Root,"node-path.txt")).Trim():cli);
      psi.EnvironmentVariables.Remove("CODEX_CLI_PATH");
      psi.EnvironmentVariables.Remove("CODEX_LAN_DESKTOP_CLI");
      var line=new StringBuilder();
      if(server){
        string relay=Required(Path.Combine(Root,@"..\app\plugins\codex-lan\relay.mjs"));
        line.Append(Quote(relay)).Append(' ').Append(Quote(cli));
      }
      foreach(var arg in args){if(line.Length>0)line.Append(' ');line.Append(Quote(arg));}
      psi.Arguments=line.ToString();
      psi.RedirectStandardInput=psi.RedirectStandardOutput=psi.RedirectStandardError=true;
      using(var p=Process.Start(psi)){
        var output=Task.Run(()=>Forward(p.StandardOutput.BaseStream,Console.OpenStandardOutput(),false));
        var error=Task.Run(()=>Forward(p.StandardError.BaseStream,Console.OpenStandardError(),false));
        Task.Run(()=>Forward(Console.OpenStandardInput(),p.StandardInput.BaseStream,true));
        p.WaitForExit();
        Task.WaitAll(new Task[]{output,error},3000);
        return p.ExitCode;
      }
    }catch{Console.Error.WriteLine("Codex LAN: unable to start the installed CLI.");return 1;}
  }
#endif
}
