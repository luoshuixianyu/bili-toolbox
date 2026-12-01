using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

namespace BiliHubTray
{
    internal static class Program
    {
        private static Mutex _mutex;

        [STAThread]
        private static void Main()
        {
            bool createdNew;
            _mutex = new Mutex(true, "Local\\BiliHubTray", out createdNew);
            if (!createdNew)
            {
                MessageBox.Show("哔哩工具箱后台已经在运行（见系统托盘）。",
                    "哔哩工具箱", MessageBoxButtons.OK, MessageBoxIcon.Information);
                return;
            }

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.ThreadException += delegate(object sender, ThreadExceptionEventArgs e)
            {
                MessageBox.Show("后台程序遇到错误：" + e.Exception.Message,
                    "哔哩工具箱", MessageBoxButtons.OK, MessageBoxIcon.Error);
            };

            try
            {
                Application.Run(new TrayForm());
            }
            finally
            {
                try { _mutex.ReleaseMutex(); } catch { }
                _mutex.Dispose();
            }
        }
    }

    internal sealed class TrayForm : Form
    {
        private readonly string _hubDir;
        private readonly string _logDir;
        private readonly int _port;
        private readonly string _healthUrl;
        private readonly LogSink _log;

        private NotifyIcon _tray;
        private ContextMenuStrip _menu;
        private ToolStripMenuItem _statusItem;
        private ToolStripMenuItem _restartItem;
        private ToolStripMenuItem _autoStartItem;
        private System.Windows.Forms.Timer _startTimer;

        private Process _child;
        private bool _externalGateway;
        private volatile bool _busy;
        private volatile bool _stopping;
        private volatile bool _exiting;
        private IntPtr _jobHandle = IntPtr.Zero;

        public TrayForm()
        {
            _hubDir = Path.GetDirectoryName(Application.ExecutablePath);
            _logDir = Path.Combine(_hubDir, "logs");
            _port = ResolvePort(_hubDir);
            _healthUrl = "http://127.0.0.1:" + _port + "/api/health";
            _log = new LogSink(_logDir);

            Text = "哔哩工具箱后台";
            ShowInTaskbar = false;
            WindowState = FormWindowState.Minimized;

            BuildTray();
            _log.Write("launcher", "托盘启动，hub=" + _hubDir + " port=" + _port);

            _startTimer = new System.Windows.Forms.Timer();
            _startTimer.Interval = 300;
            _startTimer.Tick += delegate
            {
                _startTimer.Stop();
                _startTimer.Dispose();
                KickStart();
            };
            _startTimer.Start();
        }

        protected override void SetVisibleCore(bool value)
        {
            if (!IsHandleCreated) CreateHandle();
            base.SetVisibleCore(false);
        }

        private void BuildTray()
        {
            _statusItem = new ToolStripMenuItem("后端状态：启动中…");
            _statusItem.Enabled = false;

            ToolStripMenuItem openItem = new ToolStripMenuItem("打开状态页", null, delegate { OpenUrl(_healthUrl); });
            _restartItem = new ToolStripMenuItem("重启后端", null, delegate { RestartBackend(); });
            ToolStripMenuItem logItem = new ToolStripMenuItem("打开日志目录", null, delegate { OpenLogs(); });
            _autoStartItem = new ToolStripMenuItem("开机自启", null, delegate { ToggleAutoStart(); });
            ToolStripMenuItem exitItem = new ToolStripMenuItem("退出", null, delegate { ExitApp(); });

            _menu = new ContextMenuStrip();
            _menu.Items.Add(_statusItem);
            _menu.Items.Add(new ToolStripSeparator());
            _menu.Items.Add(openItem);
            _menu.Items.Add(_restartItem);
            _menu.Items.Add(logItem);
            _menu.Items.Add(new ToolStripSeparator());
            _menu.Items.Add(_autoStartItem);
            _menu.Items.Add(exitItem);
            _menu.Opening += delegate { UpdateAutoStartCheck(); };

            _tray = new NotifyIcon();
            _tray.Icon = SystemIcons.Application;
            _tray.Text = "哔哩工具箱后台";
            _tray.ContextMenuStrip = _menu;
            _tray.DoubleClick += delegate { OpenUrl(_healthUrl); };
            _tray.Visible = true;
        }

        private void KickStart()
        {
            if (_busy || _exiting) return;
            _busy = true;
            ThreadPool.QueueUserWorkItem(delegate
            {
                try { DoStart(); }
                finally { _busy = false; }
            });
        }

        private void DoStart()
        {
            if (_exiting) return;

            if (IsHealthy())
            {
                _externalGateway = true;
                _log.Write("launcher", "检测到已有网关，跳过启动");
                SetStatus("外部网关运行中");
                return;
            }

            _externalGateway = false;
            string node = ResolveNode();
            if (node == null)
            {
                _log.Write("launcher", "未找到 node.exe");
                SetStatus("未找到 Node.js");
                Balloon("未找到 Node.js（需要 v18+）。安装后请在托盘菜单点「重启后端」。", ToolTipIcon.Error);
                return;
            }

            string server = Path.Combine(_hubDir, "gateway\\server.js");
            if (!File.Exists(server))
            {
                _log.Write("launcher", "未找到 " + server);
                SetStatus("缺少网关文件");
                Balloon("未找到 gateway\\server.js。请把 BiliHubTray.exe 放在 hub 目录下。", ToolTipIcon.Error);
                return;
            }

            _log.Write("launcher", "启动 " + node + " " + server);
            try
            {
                StartChild(node, server);
            }
            catch (Exception ex)
            {
                _log.Write("launcher", "启动失败：" + ex.Message);
                SetStatus("启动失败");
                Balloon("后端启动失败：" + ex.Message, ToolTipIcon.Error);
                return;
            }

            bool healthy = false;
            for (int i = 0; i < 10; i++)
            {
                Thread.Sleep(800);
                if (IsHealthy()) { healthy = true; break; }
                Process p = _child;
                if (p == null || p.HasExited) break;
            }

            if (healthy)
            {
                _log.Write("launcher", "后端健康检查通过");
                SetStatus("运行中");
                Balloon("字幕后端已启动。", ToolTipIcon.Info);
            }
            else
            {
                _log.Write("launcher", "后端健康检查失败");
                StopChild(false);
                SetStatus("启动失败");
                Balloon("后端启动失败，端口可能被占用。详见日志目录。", ToolTipIcon.Error);
            }
        }

        private void StartChild(string node, string server)
        {
            ProcessStartInfo psi = new ProcessStartInfo(node, "\"" + server + "\"");
            psi.WorkingDirectory = _hubDir;
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            psi.WindowStyle = ProcessWindowStyle.Hidden;
            psi.RedirectStandardOutput = true;
            psi.RedirectStandardError = true;
            psi.StandardOutputEncoding = new UTF8Encoding(false);
            psi.StandardErrorEncoding = new UTF8Encoding(false);

            Process p = new Process();
            p.StartInfo = psi;
            p.EnableRaisingEvents = true;
            p.OutputDataReceived += delegate(object sender, DataReceivedEventArgs e)
            {
                if (e.Data != null) _log.Write("out", e.Data);
            };
            p.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs e)
            {
                if (e.Data != null) _log.Write("err", e.Data);
            };
            p.Exited += delegate(object sender, EventArgs e)
            {
                OnChildExited(sender as Process);
            };

            p.Start();
            _child = p;
            AssignToJob(p);
            p.BeginOutputReadLine();
            p.BeginErrorReadLine();
            _log.Write("launcher", "node PID=" + SafePid(p));
        }

        private void OnChildExited(Process p)
        {
            if (p == null || p != _child) return;
            if (_stopping || _exiting) return;
            _child = null;
            int code = 0;
            try { code = p.ExitCode; } catch { }
            _log.Write("launcher", "后端意外退出，exit=" + code);
            SetStatus("已停止");
            Balloon("字幕后端已退出，可在托盘菜单点「重启后端」。", ToolTipIcon.Warning);
        }

        private void RestartBackend()
        {
            if (_busy || _exiting) return;
            if (_externalGateway)
            {
                Balloon("当前网关不是由托盘启动，无法从这里重启。", ToolTipIcon.Warning);
                return;
            }
            _busy = true;
            ThreadPool.QueueUserWorkItem(delegate
            {
                try
                {
                    SetStatus("重启中…");
                    StopChild(true);
                    Thread.Sleep(600);
                    DoStart();
                }
                finally { _busy = false; }
            });
        }

        private void StopChild(bool sendEnd)
        {
            Process p = _child;
            if (p == null) return;
            _stopping = true;
            int pid = SafePid(p);
            try
            {
                if (sendEnd) SendEnd();
                try { if (!p.HasExited) p.Kill(); } catch { }
                try { p.WaitForExit(3000); } catch { }
                bool stillRunning = false;
                try { stillRunning = !p.HasExited; } catch { stillRunning = false; }
                if (stillRunning && pid > 0) KillTree(pid);
            }
            finally
            {
                _child = null;
                _stopping = false;
                _log.Write("launcher", "后端已停止 pid=" + pid);
            }
        }

        private void ExitApp()
        {
            if (_exiting) return;
            _exiting = true;
            _log.Write("launcher", "托盘退出");
            ThreadPool.QueueUserWorkItem(delegate
            {
                try { StopChild(true); }
                finally
                {
                    try
                    {
                        BeginInvoke(new Action(delegate
                        {
                            try
                            {
                                _tray.Visible = false;
                                _tray.Dispose();
                                _log.Dispose();
                                CloseJob();
                                Close();
                            }
                            catch { Application.Exit(); }
                        }));
                    }
                    catch { Application.Exit(); }
                }
            });
        }

        private void SendEnd()
        {
            try
            {
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + _port + "/api/push");
                req.Method = "POST";
                req.ContentType = "application/json";
                req.Proxy = null;
                req.Timeout = 800;
                req.ReadWriteTimeout = 800;
                byte[] data = Encoding.UTF8.GetBytes("{\"type\":\"end\"}");
                req.ContentLength = data.Length;
                using (Stream s = req.GetRequestStream()) s.Write(data, 0, data.Length);
                using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse()) { }
            }
            catch { }
        }

        private bool IsHealthy()
        {
            try
            {
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(_healthUrl);
                req.Proxy = null;
                req.Timeout = 1200;
                req.ReadWriteTimeout = 1200;
                using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                {
                    if ((int)resp.StatusCode != 200) return false;
                    using (StreamReader reader = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
                    {
                        string body = reader.ReadToEnd();
                        return body.IndexOf("\"ok\":true", StringComparison.OrdinalIgnoreCase) >= 0
                            || body.IndexOf("\"ok\": true", StringComparison.OrdinalIgnoreCase) >= 0;
                    }
                }
            }
            catch { return false; }
        }

        private static int SafePid(Process p)
        {
            try { return p.Id; } catch { return 0; }
        }

        private static void KillTree(int pid)
        {
            try
            {
                ProcessStartInfo psi = new ProcessStartInfo("taskkill", "/PID " + pid + " /T /F");
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                psi.WindowStyle = ProcessWindowStyle.Hidden;
                using (Process k = Process.Start(psi))
                {
                    if (k != null) k.WaitForExit(3000);
                }
            }
            catch { }
        }

        private static string ResolveNode()
        {
            string env = Environment.GetEnvironmentVariable("BILIHUB_NODE");
            if (!String.IsNullOrEmpty(env) && File.Exists(env)) return env;

            string pf = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            string candidate = Path.Combine(pf, "nodejs\\node.exe");
            if (File.Exists(candidate)) return candidate;

            string pf86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
            candidate = Path.Combine(pf86, "nodejs\\node.exe");
            if (File.Exists(candidate)) return candidate;

            string path = Environment.GetEnvironmentVariable("PATH");
            if (!String.IsNullOrEmpty(path))
            {
                string[] parts = path.Split(';');
                for (int i = 0; i < parts.Length; i++)
                {
                    string dir = parts[i].Trim().Trim('"');
                    if (dir.Length == 0) continue;
                    try
                    {
                        candidate = Path.Combine(dir, "node.exe");
                        if (File.Exists(candidate)) return candidate;
                    }
                    catch { }
                }
            }
            return null;
        }

        private static int ResolvePort(string hubDir)
        {
            string env = Environment.GetEnvironmentVariable("BRIDGE_PORT");
            int parsed;
            if (!String.IsNullOrEmpty(env) && Int32.TryParse(env, out parsed) && parsed > 0 && parsed < 65536)
                return parsed;

            try
            {
                string configPath = Path.Combine(hubDir, "config.json");
                if (File.Exists(configPath))
                {
                    string text = File.ReadAllText(configPath, Encoding.UTF8);
                    Match m = Regex.Match(text, "\"gateway\"\\s*:\\s*\\{[^}]*?\"port\"\\s*:\\s*(\\d+)");
                    if (m.Success && Int32.TryParse(m.Groups[1].Value, out parsed) && parsed > 0 && parsed < 65536)
                        return parsed;
                }
            }
            catch { }
            return 17860;
        }

        private void SetStatus(string text)
        {
            try
            {
                if (IsDisposed) return;
                BeginInvoke(new Action(delegate
                {
                    _statusItem.Text = "后端状态：" + text;
                    string title = "哔哩工具箱后台 - " + text;
                    if (title.Length > 63) title = title.Substring(0, 63);
                    _tray.Text = title;
                    _restartItem.Enabled = !_externalGateway;
                }));
            }
            catch { }
        }

        private void Balloon(string text, ToolTipIcon icon)
        {
            try
            {
                if (IsDisposed) return;
                BeginInvoke(new Action(delegate
                {
                    if (_tray != null && _tray.Visible) _tray.ShowBalloonTip(3000, "哔哩工具箱", text, icon);
                }));
            }
            catch { }
        }

        private static void OpenUrl(string url)
        {
            try
            {
                ProcessStartInfo psi = new ProcessStartInfo(url);
                psi.UseShellExecute = true;
                Process.Start(psi);
            }
            catch { }
        }

        private void OpenLogs()
        {
            try
            {
                Directory.CreateDirectory(_logDir);
                ProcessStartInfo psi = new ProcessStartInfo("explorer.exe", "\"" + _logDir + "\"");
                psi.UseShellExecute = true;
                Process.Start(psi);
            }
            catch { }
        }

        private const string RunKey = "Software\\Microsoft\\Windows\\CurrentVersion\\Run";
        private const string RunName = "BiliHubTray";

        private bool IsAutoStart()
        {
            try
            {
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(RunKey, false))
                {
                    if (key == null) return false;
                    return key.GetValue(RunName) != null;
                }
            }
            catch { return false; }
        }

        private void ToggleAutoStart()
        {
            try
            {
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(RunKey, true))
                {
                    if (key == null) return;
                    if (IsAutoStart())
                    {
                        key.DeleteValue(RunName, false);
                        _log.Write("launcher", "已关闭开机自启");
                    }
                    else
                    {
                        key.SetValue(RunName, "\"" + Application.ExecutablePath + "\"");
                        _log.Write("launcher", "已开启开机自启");
                    }
                }
                UpdateAutoStartCheck();
            }
            catch (Exception ex)
            {
                _log.Write("launcher", "修改开机自启失败：" + ex.Message);
                Balloon("修改开机自启失败：" + ex.Message, ToolTipIcon.Error);
            }
        }

        private void UpdateAutoStartCheck()
        {
            try { _autoStartItem.Checked = IsAutoStart(); } catch { }
        }

        // ---------------- Job Object：托盘异常退出时带走 node ----------------

        [StructLayout(LayoutKind.Sequential)]
        private struct JOBOBJECT_BASIC_LIMIT_INFORMATION
        {
            public long PerProcessUserTimeLimit;
            public long PerJobUserTimeLimit;
            public uint LimitFlags;
            public UIntPtr MinimumWorkingSetSize;
            public UIntPtr MaximumWorkingSetSize;
            public uint ActiveProcessLimit;
            public UIntPtr Affinity;
            public uint PriorityClass;
            public uint SchedulingClass;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct IO_COUNTERS
        {
            public ulong ReadOperationCount;
            public ulong WriteOperationCount;
            public ulong OtherOperationCount;
            public ulong ReadTransferCount;
            public ulong WriteTransferCount;
            public ulong OtherTransferCount;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
        {
            public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
            public IO_COUNTERS IoInfo;
            public UIntPtr ProcessMemoryLimit;
            public UIntPtr JobMemoryLimit;
            public UIntPtr PeakProcessMemoryUsed;
            public UIntPtr PeakJobMemoryUsed;
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
        private static extern IntPtr CreateJobObject(IntPtr lpJobAttributes, string lpName);

        [DllImport("kernel32.dll")]
        private static extern bool SetInformationJobObject(IntPtr hJob, int infoClass, IntPtr info, uint length);

        [DllImport("kernel32.dll")]
        private static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);

        [DllImport("kernel32.dll")]
        private static extern bool CloseHandle(IntPtr hObject);

        private void EnsureJob()
        {
            if (_jobHandle != IntPtr.Zero) return;
            try
            {
                IntPtr job = CreateJobObject(IntPtr.Zero, null);
                if (job == IntPtr.Zero) return;
                JOBOBJECT_EXTENDED_LIMIT_INFORMATION info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
                info.BasicLimitInformation.LimitFlags = 0x2000; // KILL_ON_JOB_CLOSE
                int size = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
                IntPtr ptr = Marshal.AllocHGlobal(size);
                try
                {
                    Marshal.StructureToPtr(info, ptr, false);
                    SetInformationJobObject(job, 9, ptr, (uint)size);
                }
                finally { Marshal.FreeHGlobal(ptr); }
                _jobHandle = job;
            }
            catch { _jobHandle = IntPtr.Zero; }
        }

        private void AssignToJob(Process p)
        {
            EnsureJob();
            if (_jobHandle == IntPtr.Zero) return;
            try { AssignProcessToJobObject(_jobHandle, p.Handle); } catch { }
        }

        private void CloseJob()
        {
            if (_jobHandle == IntPtr.Zero) return;
            try { CloseHandle(_jobHandle); } catch { }
            _jobHandle = IntPtr.Zero;
        }
    }

    internal sealed class LogSink : IDisposable
    {
        private readonly object _gate = new object();
        private readonly string _dir;
        private StreamWriter _writer;
        private DateTime _day;

        public LogSink(string dir)
        {
            _dir = dir;
            try { Directory.CreateDirectory(_dir); } catch { }
        }

        public void Write(string source, string line)
        {
            lock (_gate)
            {
                try
                {
                    DateTime today = DateTime.Today;
                    if (_writer == null || _day != today)
                    {
                        if (_writer != null) { try { _writer.Dispose(); } catch { } }
                        _day = today;
                        string path = Path.Combine(_dir, "hub-" + today.ToString("yyyyMMdd") + ".log");
                        FileStream fs = new FileStream(path, FileMode.Append, FileAccess.Write,
                            FileShare.ReadWrite | FileShare.Delete);
                        _writer = new StreamWriter(fs, new UTF8Encoding(false));
                        _writer.AutoFlush = true;
                    }
                    _writer.WriteLine(DateTime.Now.ToString("HH:mm:ss.fff") + " [" + source + "] " + line);
                }
                catch { }
            }
        }

        public void Dispose()
        {
            lock (_gate)
            {
                if (_writer != null)
                {
                    try { _writer.Dispose(); } catch { }
                    _writer = null;
                }
            }
        }
    }
}