using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: System.Reflection.AssemblyVersion("1.0.0.0")]
[assembly: System.Reflection.AssemblyFileVersion("1.0.0.0")]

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
        private ToolStripMenuItem _lyricItem;
        private ToolStripMenuItem _lockLyricItem;
        private ToolStripMenuItem _closeLyricItem;
        private LyricForm _lyric;
        private System.Windows.Forms.Timer _startTimer;

        private DateTime _lastRecovery = DateTime.MinValue;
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

            _lyric = new LyricForm("http://127.0.0.1:" + _port + "/api/now", _log);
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
            _lyricItem = new ToolStripMenuItem("显示歌词窗", null, delegate { ToggleLyric(); });
            _lockLyricItem = new ToolStripMenuItem("锁定歌词窗", null, delegate { ToggleLyricLock(); });
            _closeLyricItem = new ToolStripMenuItem("关闭歌词窗", null, delegate { if (_lyric != null) _lyric.Hide(); });

            ToolStripMenuItem openItem = new ToolStripMenuItem("打开状态页", null, delegate { OpenUrl(_healthUrl); });
            _restartItem = new ToolStripMenuItem("重启后端", null, delegate { RestartBackend(); });
            ToolStripMenuItem logItem = new ToolStripMenuItem("打开日志目录", null, delegate { OpenLogs(); });
            _autoStartItem = new ToolStripMenuItem("开机自启", null, delegate { ToggleAutoStart(); });
            ToolStripMenuItem exitItem = new ToolStripMenuItem("退出", null, delegate { ExitApp(); });

            _menu = new ContextMenuStrip();
            _menu.Items.Add(_statusItem);
            _menu.Items.Add(new ToolStripSeparator());
            _menu.Items.Add(_lyricItem);
            _menu.Items.Add(_lockLyricItem);
            _menu.Items.Add(_lyric.MakeLayoutMenu());
            _menu.Items.Add(_lyric.MakeThemeMenu());
            _menu.Items.Add(_lyric.MakeSizeMenu());
            _menu.Items.Add(_closeLyricItem);
            _menu.Items.Add("智能字幕设置", null, delegate { OpenUrl("http://127.0.0.1:" + _port + "/settings"); });
            _menu.Items.Add(openItem);
            _menu.Items.Add(_restartItem);
            _menu.Items.Add(logItem);
            _menu.Items.Add(new ToolStripSeparator());
            _menu.Items.Add(_autoStartItem);
            _menu.Items.Add(exitItem);
            _menu.Opening += delegate
            {
                UpdateAutoStartCheck();
                _lyricItem.Checked = _lyric != null && _lyric.Visible;
                _lockLyricItem.Checked = _lyric != null && _lyric.Locked;
            };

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
                Balloon("字幕后端已启动。托盘菜单可打开置顶歌词窗。", ToolTipIcon.Info);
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
            if (_busy) return; // 启动阶段由 DoStart 的健康检查统一报错
            if (code == 1 && !_externalGateway && (DateTime.UtcNow - _lastRecovery).TotalMinutes >= 10)
            {
                _lastRecovery = DateTime.UtcNow;
                _log.Write("launcher", "运行时异常，尝试自动恢复一次");
                SetStatus("正在恢复…");
                ThreadPool.QueueUserWorkItem(delegate {
                    Thread.Sleep(2000);
                    if (!_exiting && !_stopping && _child == null && !_busy) KickStart();
                });
                return;
            }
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
                                if (_lyric != null) _lyric.CloseForExit();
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

        private void ToggleLyric()
        {
            if (_lyric == null) return;
            if (_lyric.Visible)
            {
                _lyric.Hide();
            }
            else
            {
                _lyric.Show();
                _lyric.BringToFront();
            }
            _lyricItem.Checked = _lyric.Visible;
        }

        private void ToggleLyricLock()
        {
            if (_lyric == null) return;
            _lyric.SetLocked(!_lyric.Locked);
            _lockLyricItem.Checked = _lyric.Locked;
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

    internal sealed class LyricForm : Form
    {
        private const int WM_NCLBUTTONDOWN = 0xA1;
        private const int WM_NCHITTEST = 0x84;
        private const int HT_CAPTION = 0x2;
        private const int HTLEFT = 10;
        private const int HTRIGHT = 11;
        private const int HTTOP = 12;
        private const int HTTOPLEFT = 13;
        private const int HTTOPRIGHT = 14;
        private const int HTBOTTOM = 15;
        private const int HTBOTTOMLEFT = 16;
        private const int HTBOTTOMRIGHT = 17;
        private const int GWL_EXSTYLE = -20;
        private const int WS_EX_TRANSPARENT = 0x20;
        private const int WS_EX_LAYERED = 0x80000;
        private const int WS_EX_NOACTIVATE = 0x08000000;
        private const uint SWP_NOSIZE = 0x1;
        private const uint SWP_NOMOVE = 0x2;
        private const uint SWP_NOZORDER = 0x4;
        private const uint SWP_NOACTIVATE = 0x10;
        private const uint SWP_FRAMECHANGED = 0x20;

        [DllImport("user32.dll")]
        private static extern bool ReleaseCapture();
        [DllImport("user32.dll")]
        private static extern IntPtr SendMessage(IntPtr hWnd, int msg, int wParam, int lParam);
        [DllImport("user32.dll")]
        private static extern int GetWindowLong(IntPtr hWnd, int nIndex);
        [DllImport("user32.dll")]
        private static extern int SetWindowLong(IntPtr hWnd, int nIndex, int dwNewLong);
        [DllImport("user32.dll")]
        private static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter,
            int X, int Y, int cx, int cy, uint uFlags);

        private readonly string _url;
        private readonly LogSink _log;
        private enum Arrangement { Center, Forward, Pair, Solo }
        private Arrangement _arrangement;
        // 展示模型与排版分离。副行只展示网关已有的内容，不发起翻译。
        private sealed class Verse
        {
            public string Previous, Current, Next, Following, Secondary;
        }
        private Verse _verse;
        private string _idle = "静候开场";
        private readonly ToolTip _tip = new ToolTip();
        private bool _hoverLock;
        private Rectangle LockBox { get { return new Rectangle(ClientSize.Width - 43, 10, 32, 32); } }
        private readonly System.Threading.Timer _timer;
        private readonly string _configPath;
        private int _busy;
        private string _lastKey = string.Empty;
        private bool _allowClose;
        private bool _locked;
        private string _theme = "dark";
        private bool _light { get { return _theme == "light"; } }
        private bool Glass { get { return _theme == "transparent"; } }
        private long _lastWindowSeq;

        public LyricForm(string url, LogSink log)
        {
            _url = url;
            _log = log;
            Text = "哔哩工具箱 · 歌词";
            FormBorderStyle = FormBorderStyle.None;
            TopMost = true;
            ShowInTaskbar = false;
            StartPosition = FormStartPosition.Manual;
            // 窗口由预乘 Alpha 位图直接合成，不使用色键或系统边框。
            SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.ResizeRedraw, true);

            _configPath = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "BiliHubTray", "lyric-window.json");

            MinimumSize = new Size(300, 116);
            Size = new Size(700, 158);
            LoadConfig();
            ApplyTheme();
            ContextMenuStrip menu = new ContextMenuStrip();
            menu.Items.Add(MakeLayoutMenu());
            menu.Items.Add(MakeThemeMenu());
            menu.Items.Add(MakeSizeMenu());
            menu.Items.Add("锁定歌词窗", null, delegate { SetLocked(true); });
            menu.Items.Add("隐藏歌词窗", null, delegate { Hide(); });
            ContextMenuStrip = menu;
            // 先创建句柄但不显示：隐藏状态下也要能收到扩展发来的唤醒请求
            CreateHandle();
            _timer = new System.Threading.Timer(Poll, null, 1000, 1000);
        }

        public bool Locked
        {
            get { return _locked; }
        }

        private static readonly int[] FontSizes = { 20, 24, 28, 32, 36, 40, 48 };
        private int _fontPixels = 32;

        public ToolStripMenuItem MakeSizeMenu()
        {
            ToolStripMenuItem menu = new ToolStripMenuItem("歌词字号");
            for (int i = 0; i < FontSizes.Length; i++)
            {
                int px = FontSizes[i];
                ToolStripMenuItem item = new ToolStripMenuItem(px + " px" + (px == 32 ? "（默认）" : ""), null, delegate {
                    if (_fontPixels == px) return;
                    _fontPixels = px;
                    // 增大字号时按当前行数留够高度，保留用户设定的宽度。
                    int rows = _arrangement == Arrangement.Solo ? 0 : _arrangement == Arrangement.Pair ? 1 : 2;
                    if (_verse != null && !string.IsNullOrWhiteSpace(_verse.Secondary)) rows++;
                    int needed = 22 + (int)Math.Ceiling(px * 1.68) + rows * (int)Math.Ceiling(px * 0.94);
                    if (Height < needed)
                    {
                        Rectangle area = Screen.FromControl(this).WorkingArea;
                        Bounds = new Rectangle(Left, Math.Max(area.Top, Math.Min(Top, area.Bottom - needed)), Width, needed);
                    }
                    Invalidate();
                    SaveBounds();
                });
                menu.DropDownOpening += delegate { item.Checked = _fontPixels == px; };
                menu.DropDownItems.Add(item);
            }
            return menu;
        }

        public ToolStripMenuItem MakeThemeMenu()
        {
            ToolStripMenuItem menu = new ToolStripMenuItem("歌词窗背景");
            string[] keys = { "dark", "light", "transparent" };
            string[] names = { "深色", "浅色", "透明底" };
            for (int i = 0; i < keys.Length; i++)
            {
                string key = keys[i];
                ToolStripMenuItem item = new ToolStripMenuItem(names[i], null, delegate {
                    if (_theme == key) return;
                    _theme = key;
                    ApplyTheme();
                    SaveBounds();
                });
                menu.DropDownOpening += delegate { item.Checked = _theme == key; };
                menu.DropDownItems.Add(item);
            }
            return menu;
        }

        public void CloseForExit()
        {
            _allowClose = true;
            Close();
        }

        public ToolStripMenuItem MakeLayoutMenu()
        {
            ToolStripMenuItem menu = new ToolStripMenuItem("歌词排列");
            string[] names = { "上一句 · 当前句 · 下一句", "当前句 · 后两句", "当前句 · 下一句", "仅当前句" };
            for (int i = 0; i < names.Length; i++)
            {
                Arrangement mode = (Arrangement)i;
                menu.DropDownItems.Add(names[i], null, delegate {
                    _arrangement = mode;
                    Invalidate();
                    SaveBounds();
                });
            }
            menu.DropDownOpening += delegate {
                for (int i = 0; i < names.Length; i++)
                    ((ToolStripMenuItem)menu.DropDownItems[i]).Checked = i == (int)_arrangement;
            };
            return menu;
        }

        private GraphicsPath Outline()
        {
            int w = ClientSize.Width - 1, h = ClientSize.Height - 1;
            GraphicsPath path = new GraphicsPath();
            path.AddArc(0, 0, 36, 36, 180, 90);
            path.AddArc(w - 36, 0, 36, 36, 270, 90);
            path.AddArc(w - 36, h - 36, 36, 36, 0, 90);
            path.AddArc(0, h - 36, 36, 36, 90, 90);
            path.CloseFigure();
            return path;
        }

        [StructLayout(LayoutKind.Sequential, Pack = 1)]
        private struct Blend { public byte Operation, Flags, Opacity, Format; }
        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool UpdateLayeredWindow(IntPtr hwnd, IntPtr dest, IntPtr pos,
            ref Size size, IntPtr source, ref Point origin, int key, ref Blend blend, int flags);
        [DllImport("gdi32.dll")] private static extern IntPtr CreateCompatibleDC(IntPtr dc);
        [DllImport("gdi32.dll")] private static extern bool DeleteDC(IntPtr dc);
        [DllImport("gdi32.dll")] private static extern bool DeleteObject(IntPtr obj);
        [DllImport("gdi32.dll")] private static extern IntPtr SelectObject(IntPtr dc, IntPtr obj);

        protected override CreateParams CreateParams
        {
            get
            {
                CreateParams cp = base.CreateParams;
                cp.ExStyle |= WS_EX_LAYERED;
                cp.ClassStyle &= ~0x20000; // CS_DROPSHADOW
                return cp;
            }
        }

        protected override void OnPaintBackground(PaintEventArgs e) { }

        protected override void OnPaint(PaintEventArgs e)
        {
            Size size = ClientSize;
            if (size.Width < 100 || size.Height < 60) return;
            using (Bitmap bitmap = new Bitmap(size.Width, size.Height, System.Drawing.Imaging.PixelFormat.Format32bppPArgb))
            {
                using (Graphics canvas = Graphics.FromImage(bitmap))
                {
                    canvas.Clear(Color.Transparent);
                    canvas.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
                    DrawLyrics(canvas);
                }
                IntPtr pixels = bitmap.GetHbitmap(Color.FromArgb(0));
                IntPtr dc = CreateCompatibleDC(IntPtr.Zero);
                IntPtr previous = SelectObject(dc, pixels);
                try
                {
                    Point origin = Point.Empty;
                    Blend blend = new Blend { Opacity = (byte)(Glass ? 255 : _light ? 247 : 237), Format = 1 };
                    if (!UpdateLayeredWindow(Handle, IntPtr.Zero, IntPtr.Zero, ref size, dc, ref origin, 0, ref blend, 2))
                        _log.Write("launcher", "歌词窗合成失败 " + Marshal.GetLastWin32Error());
                }
                finally
                {
                    SelectObject(dc, previous);
                    DeleteObject(pixels);
                    DeleteDC(dc);
                }
            }
        }

        private void DrawLineText(Graphics g, string text, int y, int height, float size, Color color, bool primary)
        {
            if (string.IsNullOrWhiteSpace(text)) return;
            int pad = !_locked && y < LockBox.Bottom && y + height > LockBox.Top ? 48 : 18;
            Rectangle box = new Rectangle(pad, y, ClientSize.Width - 2 * pad, height);
            FontStyle style = primary ? FontStyle.Bold : FontStyle.Regular;
            bool wrap = false;
            text = text.Replace('\n', ' ').Replace('\r', ' ').Trim();
            float min = Math.Min(size, primary ? 16 : 12);
            using (Font probe = new Font("Microsoft YaHei UI", size, style, GraphicsUnit.Pixel))
            {
                float width = g.MeasureString(text, probe).Width;
                if (width > box.Width)
                {
                    wrap = primary && height >= 46 && width * min > box.Width * size;
                    float scale = wrap ? 1.88f : 1f;
                    size = Math.Max(min, Math.Min(size, Math.Min(height / (wrap ? 2.85f : 1.4f), size * box.Width * scale / width)));
                }
            }
            using (Font font = new Font("Microsoft YaHei UI", size, style, GraphicsUnit.Pixel))
            using (Brush ink = new SolidBrush(color))
            using (StringFormat layout = new StringFormat())
            {
                layout.Alignment = layout.LineAlignment = StringAlignment.Center;
                layout.Trimming = StringTrimming.EllipsisCharacter;
                if (!wrap) layout.FormatFlags |= StringFormatFlags.NoWrap;
                g.DrawString(text, font, ink, box, layout);
            }
        }

        private void DrawLyrics(Graphics g)
        {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            Color ink = _light ? Color.FromArgb(31, 52, 66) : Color.FromArgb(247, 248, 246);
            Color muted = _light ? Color.FromArgb(88, 108, 119) : Color.FromArgb(174, 189, 204);
            Color accent = _light ? Color.FromArgb(33, 119, 116) : Color.FromArgb(157, 222, 211);
            Color start = _light ? Color.FromArgb(235, 247, 245) : Color.FromArgb(21, 42, 49);
            Color end = _light ? Color.FromArgb(249, 247, 244) : Color.FromArgb(30, 29, 46);
            if (!Glass)
            {
                using (LinearGradientBrush wash = new LinearGradientBrush(ClientRectangle, start, end, 18f))
                using (GraphicsPath outline = Outline()) g.FillPath(wash, outline);
            }

            int h = ClientSize.Height, mid = ClientSize.Width / 2;
            if (_verse == null)
            {
                // 一弯月与两道细线，给待机状态留白。
                int y = h / 2 - 18;
                using (Pen pen = new Pen(accent, 1.6f))
                {
                    g.DrawArc(pen, mid - 10, y - 10, 20, 20, 17, 234);
                    g.DrawArc(pen, mid - 4, y - 15, 20, 20, 71, 126);
                    g.DrawLine(pen, mid + 6, y - 9, mid + 6, y - 3);
                    g.DrawLine(pen, mid + 3, y - 6, mid + 9, y - 6);
                }
                using (Pen rule = new Pen(Color.FromArgb(95, accent)))
                {
                    g.DrawLine(rule, mid - 69, y, mid - 22, y);
                    g.DrawLine(rule, mid + 22, y, mid + 69, y);
                }
                DrawLineText(g, _idle, h / 2 + 1, 32, 18, ink, false);
            }
            else
            {
                bool center = _arrangement == Arrangement.Center;
                bool forward = _arrangement == Arrangement.Forward;
                bool secondary = !string.IsNullOrWhiteSpace(_verse.Secondary);
                int count = (center || forward ? 2 : _arrangement == Arrangement.Pair ? 1 : 0) + (secondary ? 1 : 0);
                int small = Math.Min((int)Math.Ceiling(_fontPixels * 0.94), (h - 20) * 5 / (9 + 5 * count));
                int main = Math.Min(Math.Max(84, 2 * _fontPixels), h - 20 - small * count);
                int y = (h - main - small * count) / 2;
                float minor = Math.Min(_fontPixels * 0.53f, small * 0.59f);
                if (center) { DrawLineText(g, _verse.Previous, y, small, minor, muted, false); y += small; }
                DrawLineText(g, _verse.Current, y, main, Math.Min(_fontPixels, main * 0.61f), ink, true);
                y += main;
                if (secondary) { DrawLineText(g, _verse.Secondary, y, small, minor, accent, false); y += small; }
                if (_arrangement != Arrangement.Solo) DrawLineText(g, _verse.Next, y, small, minor, muted, false);
                if (forward) DrawLineText(g, _verse.Following, y + small, small, minor, muted, false);
            }

            if (!_locked)
            {
                if (Glass)
                {
                    using (Pen grip = new Pen(accent, 3f))
                    {
                        g.DrawLine(grip, mid - 18, h - 14, mid + 18, h - 14);
                        g.DrawLine(grip, ClientSize.Width - 10, h - 5, ClientSize.Width - 5, h - 10);
                    }
                }
                Rectangle r = LockBox;
                int x = r.X + 16, y = r.Y + 16;
                using (Brush bg = new SolidBrush(Color.FromArgb(_hoverLock ? 48 : 18, accent)))
                using (Pen pen = new Pen(_hoverLock ? accent : muted, 1.6f))
                {
                    g.FillEllipse(bg, r);
                    pen.LineJoin = LineJoin.Round;
                    g.DrawArc(pen, x - 4, y - 8, 8, 9, 180, 180);
                    g.DrawLine(pen, x - 4, y - 4, x - 4, y - 1);
                    g.DrawLine(pen, x + 4, y - 4, x + 4, y - 1);
                    g.DrawRectangle(pen, x - 6, y - 1, 12, 9);
                    g.DrawLine(pen, x, y + 2, x, y + 5);
                }
            }
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == WM_NCHITTEST && !_locked && IsHandleCreated)
            {
                int lp = m.LParam.ToInt32();
                int sx = unchecked((short)(lp & 0xFFFF));
                int sy = unchecked((short)((lp >> 16) & 0xFFFF));
                Point point = PointToClient(new Point(sx, sy));
                int edge = 10;
                bool left = point.X <= edge;
                bool right = point.X >= ClientSize.Width - edge;
                bool top = point.Y <= edge;
                bool bottom = point.Y >= ClientSize.Height - edge;
                int hit = 0;
                if (left && top) hit = HTTOPLEFT;
                else if (right && top) hit = HTTOPRIGHT;
                else if (left && bottom) hit = HTBOTTOMLEFT;
                else if (right && bottom) hit = HTBOTTOMRIGHT;
                else if (left) hit = HTLEFT;
                else if (right) hit = HTRIGHT;
                else if (top) hit = HTTOP;
                else if (bottom) hit = HTBOTTOM;
                if (hit != 0)
                {
                    m.Result = (IntPtr)hit;
                    return;
                }
            }
            base.WndProc(ref m);
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            if (_locked) ApplyLockStyle();
        }

        public void SetLocked(bool locked)
        {
            if (_locked == locked) return;
            _locked = locked;
            _hoverLock = false;
            _tip.SetToolTip(this, null);
            Cursor = Cursors.Default;
            Invalidate();
            if (IsHandleCreated) ApplyLockStyle();
        }

        private void ApplyLockStyle()
        {
            if (!IsHandleCreated) return;
            int exStyle = GetWindowLong(Handle, GWL_EXSTYLE);
            if (_locked)
            {
                exStyle |= WS_EX_TRANSPARENT | WS_EX_LAYERED | WS_EX_NOACTIVATE;
            }
            else
            {
                exStyle &= ~(WS_EX_TRANSPARENT | WS_EX_NOACTIVATE);
            }
            SetWindowLong(Handle, GWL_EXSTYLE, exStyle);
            SetWindowPos(Handle, IntPtr.Zero, 0, 0, 0, 0,
                SWP_NOSIZE | SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED);
        }

        private void ApplyTheme()
        {
            Invalidate();
        }

        protected override void OnMouseMove(MouseEventArgs e)
        {
            base.OnMouseMove(e);
            bool hover = !_locked && LockBox.Contains(e.Location);
            if (hover == _hoverLock) return;
            _hoverLock = hover;
            Cursor = hover ? Cursors.Hand : Cursors.Default;
            _tip.SetToolTip(this, hover ? "锁定并穿透鼠标 · 从托盘菜单解锁" : null);
            Invalidate(LockBox);
        }

        protected override void OnMouseLeave(EventArgs e)
        {
            base.OnMouseLeave(e);
            _hoverLock = false;
            Cursor = Cursors.Default;
            _tip.SetToolTip(this, null);
            Invalidate(LockBox);
        }

        protected override void OnMouseDown(MouseEventArgs e)
        {
            base.OnMouseDown(e);
            if (_locked || e.Button != MouseButtons.Left) return;
            if (LockBox.Contains(e.Location)) { SetLocked(true); return; }
            ReleaseCapture();
            SendMessage(Handle, WM_NCLBUTTONDOWN, HT_CAPTION, 0);
        }

        protected override void OnVisibleChanged(EventArgs e)
        {
            base.OnVisibleChanged(e);
            if (_timer != null)
            {
                if (Visible) _timer.Change(200, 250);
                else _timer.Change(1000, 1000);
            }
            if (!Visible) SaveBounds();
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (!_allowClose)
            {
                e.Cancel = true;
                Hide();
                return;
            }
            SaveBounds();
            base.OnFormClosing(e);
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing && _timer != null) _timer.Dispose();
            if (disposing && _tip != null) _tip.Dispose();
            base.Dispose(disposing);
        }

        private void Poll(object state)
        {
            if (Interlocked.Exchange(ref _busy, 1) == 1) return;
            try
            {
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(_url);
                req.Proxy = null;
                req.Timeout = 900;
                req.ReadWriteTimeout = 900;
                using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                using (StreamReader reader = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
                {
                    string text = reader.ReadToEnd();
                    Dictionary<string, object> json =
                        new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(text);
                    if (IsDisposed || !IsHandleCreated) return;
                    try { BeginInvoke(new Action(delegate { Apply(json); })); } catch { }
                }
            }
            catch
            {
                ShowWaiting();
            }
            finally
            {
                Interlocked.Exchange(ref _busy, 0);
            }
        }

        private void SetIdle(string message)
        {
            if (_verse == null && _idle == message) return;
            _verse = null;
            _idle = message;
            _lastKey = string.Empty;
            Invalidate();
        }

        private void ShowWaiting()
        {
            if (IsDisposed || !IsHandleCreated) return;
            try { BeginInvoke(new Action(delegate { SetIdle("正在连接网关…"); })); }
            catch { }
        }

        private void Apply(Dictionary<string, object> json)
        {
            HandleWindowRequest(json);
            bool has = json.ContainsKey("hasSubtitle") && Convert.ToBoolean(json["hasSubtitle"]);
            Dictionary<string, object> line = json.ContainsKey("line") ? json["line"] as Dictionary<string, object> : null;
            string current = Str(line, "text");
            if (!has || current.Length == 0)
            {
                SetIdle(has ? "静候第一句" : "静候开场");
                return;
            }
            Verse verse = new Verse {
                Previous = Str(json, "prev"), Current = current, Next = Str(json, "next"),
                Following = Str(json, "next2"), Secondary = Str(json, "translation")
            };
            string key = string.Join("\u0001", verse.Previous, verse.Current, verse.Next, verse.Following, verse.Secondary);
            if (key == _lastKey) return;
            _lastKey = key;
            _verse = verse;
            Invalidate();
        }

        private void HandleWindowRequest(Dictionary<string, object> json)
        {
            long seq = 0;
            try
            {
                if (json.ContainsKey("windowSeq")) seq = Convert.ToInt64(json["windowSeq"]);
            }
            catch { }
            if (seq <= _lastWindowSeq) return;
            _lastWindowSeq = seq;
            string action = Str(json, "windowAction");
            if (action == "show") ShowFromBackend();
            else if (action == "hide") Hide();
            else if (action == "toggle")
            {
                if (Visible) Hide();
                else ShowFromBackend();
            }
        }

        private void ShowFromBackend()
        {
            if (!Visible) Show();
            TopMost = true;
            BringToFront();
        }

        private static string Str(Dictionary<string, object> dict, string key)
        {
            object value;
            if (dict != null && dict.TryGetValue(key, out value) && value != null) return Convert.ToString(value);
            return string.Empty;
        }

        private void LoadConfig()
        {
            try
            {
                if (File.Exists(_configPath))
                {
                    Dictionary<string, object> json = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(
                        File.ReadAllText(_configPath, Encoding.UTF8));
                    int px;
                    if (int.TryParse(Str(json, "fontPixels"), out px) && Array.IndexOf(FontSizes, px) >= 0)
                        _fontPixels = px;
                    string theme = Str(json, "theme");
                    _theme = theme == "light" || theme == "transparent" ? theme : "dark";
                    Arrangement mode;
                    if (Enum.TryParse(Str(json, "arrangement"), out mode) && Enum.IsDefined(typeof(Arrangement), mode))
                        _arrangement = mode;
                    int x = Convert.ToInt32(json["x"]);
                    int y = Convert.ToInt32(json["y"]);
                    int w = Convert.ToInt32(json["width"]);
                    int h = Convert.ToInt32(json["height"]);
                    if (w >= MinimumSize.Width && h >= MinimumSize.Height)
                    {
                        Rectangle saved = new Rectangle(x, y, w, h);
                        foreach (Screen screen in Screen.AllScreens)
                        {
                            if (screen.WorkingArea.IntersectsWith(saved))
                            {
                                Bounds = saved;
                                return;
                            }
                        }
                    }
                }
            }
            catch { }

            Rectangle area = Screen.PrimaryScreen.WorkingArea;
            Bounds = new Rectangle(
                area.Left + (area.Width - Width) / 2,
                area.Bottom - Height - 80,
                Width, Height);
        }

        private void SaveBounds()
        {
            try
            {
                string dir = Path.GetDirectoryName(_configPath);
                if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
                Dictionary<string, object> json = new Dictionary<string, object>();
                json["x"] = Bounds.X;
                json["y"] = Bounds.Y;
                json["width"] = Bounds.Width;
                json["height"] = Bounds.Height;
                json["arrangement"] = _arrangement.ToString();
                json["theme"] = _theme;
                json["fontPixels"] = _fontPixels;
                File.WriteAllText(_configPath, new JavaScriptSerializer().Serialize(json), Encoding.UTF8);
            }
            catch (Exception ex)
            {
                if (_log != null) _log.Write("lyric", "保存窗口位置失败：" + ex.Message);
            }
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
