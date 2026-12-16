using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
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
        private ToolStripMenuItem _lyricItem;
        private ToolStripMenuItem _lockLyricItem;
        private ToolStripMenuItem _lightLyricItem;
        private ToolStripMenuItem _closeLyricItem;
        private LyricForm _lyric;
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
            _lyric = new LyricForm("http://127.0.0.1:" + _port + "/api/now", _log);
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
            _lightLyricItem = new ToolStripMenuItem("浅色歌词窗", null, delegate { ToggleLyricTheme(); });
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
            _menu.Items.Add(_lightLyricItem);
            _menu.Items.Add(_closeLyricItem);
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
                _lightLyricItem.Checked = _lyric != null && _lyric.Light;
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

        private void ToggleLyricTheme()
        {
            if (_lyric == null) return;
            _lyric.SetLight(!_lyric.Light);
            _lightLyricItem.Checked = _lyric.Light;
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
        private readonly Label _prev;
        private readonly Label _cur;
        private readonly Label _next;
        private readonly Label _trans;
        private readonly Label _lockBtn;
        private readonly System.Threading.Timer _timer;
        private readonly string _configPath;
        private int _busy;
        private string _lastKey = string.Empty;
        private bool _allowClose;
        private bool _locked;
        private bool _light;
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
            DoubleBuffered = true;

            _configPath = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "BiliHubTray", "lyric-window.json");

            _prev = MakeLabel(10.5f, FontStyle.Regular, Color.FromArgb(160, 164, 174));
            _cur = MakeLabel(20f, FontStyle.Bold, Color.White);
            _trans = MakeLabel(10f, FontStyle.Regular, Color.FromArgb(125, 211, 252));
            _next = MakeLabel(10.5f, FontStyle.Regular, Color.FromArgb(130, 134, 144));
            _lockBtn = new Label();
            _lockBtn.AutoSize = false;
            _lockBtn.TextAlign = ContentAlignment.MiddleCenter;
            _lockBtn.Text = "锁定";
            _lockBtn.Font = new Font("Microsoft YaHei", 9f, FontStyle.Regular);
            _lockBtn.BackColor = Color.Transparent;
            _lockBtn.Cursor = Cursors.Hand;
            _lockBtn.Click += delegate { SetLocked(true); };

            Controls.Add(_prev);
            Controls.Add(_cur);
            Controls.Add(_trans);
            Controls.Add(_next);
            Controls.Add(_lockBtn);
            _trans.Visible = false;

            Size = new Size(720, 142);
            MinimumSize = new Size(320, 120);

            LoadConfig();
            ApplyTheme();
            LayoutLabels();
            _cur.Text = "等待播放…";
            // 先创建句柄但不显示：隐藏状态下也要能收到扩展发来的唤醒请求
            CreateHandle();
            _timer = new System.Threading.Timer(Poll, null, 1000, 1000);
        }

        public bool Locked
        {
            get { return _locked; }
        }

        public bool Light
        {
            get { return _light; }
        }

        public void CloseForExit()
        {
            _allowClose = true;
            Close();
        }

        private Label MakeLabel(float size, FontStyle style, Color color)
        {
            Label label = new Label();
            label.AutoSize = false;
            label.TextAlign = ContentAlignment.MiddleCenter;
            label.BackColor = Color.Transparent;
            label.ForeColor = color;
            label.Font = new Font("Microsoft YaHei", size, style);
            label.Cursor = Cursors.SizeAll;
            label.MouseDown += BeginDrag;
            return label;
        }

        private void LayoutLabels()
        {
            if (_prev == null || _cur == null || _trans == null || _next == null || _lockBtn == null) return;
            int pad = 18;
            int width = Math.Max(0, ClientSize.Width - pad * 2);
            int prevH = _prev.Font.Height + 2;
            int curH = _cur.Font.Height + 16;
            int transH = _trans.Font.Height + 2;
            int nextH = _next.Font.Height + 2;

            // 当前句垂直居中，上一句在上、译文/下一句在下
            int curTop = Math.Max(6, (ClientSize.Height - curH) / 2);
            _prev.SetBounds(pad, Math.Max(2, curTop - 8 - prevH), width, prevH);
            _cur.SetBounds(pad, curTop, width, curH);

            int below = curTop + curH + 4;
            if (_trans.Visible)
            {
                _trans.SetBounds(pad, below, width, transH);
                below += transH + 2;
            }
            else
            {
                _trans.SetBounds(pad, below, 0, 0);
            }
            _next.SetBounds(pad, Math.Min(ClientSize.Height - nextH - 2, below + 6), width, nextH);
            _lockBtn.SetBounds(Math.Max(0, ClientSize.Width - 82), 12, 60, 22);
        }

        protected override void OnResize(EventArgs e)
        {
            base.OnResize(e);
            LayoutLabels();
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
            _lockBtn.Visible = !locked;
            if (IsHandleCreated) ApplyLockStyle();
        }

        public void SetLight(bool light)
        {
            if (_light == light) return;
            _light = light;
            ApplyTheme();
            SaveBounds();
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

        private Color CurPrimary()
        {
            return _light ? Color.FromArgb(16, 20, 28) : Color.White;
        }

        private Color CurMuted()
        {
            return _light ? Color.FromArgb(110, 116, 126) : Color.FromArgb(150, 150, 150);
        }

        private void ApplyTheme()
        {
            if (_light)
            {
                BackColor = Color.FromArgb(248, 249, 252);
                Opacity = 0.94;
                _prev.ForeColor = Color.FromArgb(96, 102, 112);
                _trans.ForeColor = Color.FromArgb(3, 105, 161);
                _next.ForeColor = Color.FromArgb(110, 116, 126);
                _lockBtn.ForeColor = Color.FromArgb(70, 76, 86);
            }
            else
            {
                BackColor = Color.FromArgb(18, 20, 26);
                Opacity = 0.86;
                _prev.ForeColor = Color.FromArgb(160, 164, 174);
                _trans.ForeColor = Color.FromArgb(125, 211, 252);
                _next.ForeColor = Color.FromArgb(130, 134, 144);
                _lockBtn.ForeColor = Color.FromArgb(220, 220, 220);
            }
            _cur.ForeColor = _lastKey.Length > 0 ? CurPrimary() : CurMuted();
        }

        protected override void OnMouseDown(MouseEventArgs e)
        {
            base.OnMouseDown(e);
            BeginDrag(this, e);
        }

        private void BeginDrag(object sender, MouseEventArgs e)
        {
            if (e.Button != MouseButtons.Left) return;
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

        private void ShowWaiting()
        {
            if (IsDisposed || !IsHandleCreated) return;
            try
            {
                BeginInvoke(new Action(delegate
                {
                    if (_cur.Text == "等待网关…") return;
                    _lastKey = string.Empty;
                    _cur.ForeColor = CurMuted();
                    _cur.Text = "等待网关…";
                    _prev.Text = string.Empty;
                    _next.Text = string.Empty;
                    _trans.Text = string.Empty;
                    if (_trans.Visible)
                    {
                        _trans.Visible = false;
                        LayoutLabels();
                    }
                }));
            }
            catch { }
        }

        private void Apply(Dictionary<string, object> json)
        {
            HandleWindowRequest(json);

            bool hasSubtitle = json.ContainsKey("hasSubtitle") && Convert.ToBoolean(json["hasSubtitle"]);
            string prev = Str(json, "prev");
            string next = Str(json, "next");
            string trans = Str(json, "translation");
            Dictionary<string, object> line = json.ContainsKey("line") ? json["line"] as Dictionary<string, object> : null;
            string current = line != null ? Str(line, "text") : string.Empty;

            if (!hasSubtitle || current.Length == 0)
            {
                string message = hasSubtitle ? string.Empty : "打开 B 站视频后显示歌词";
                if (_cur.Text != message)
                {
                    _lastKey = string.Empty;
                    _cur.ForeColor = CurMuted();
                    _cur.Text = message;
                    _prev.Text = string.Empty;
                    _next.Text = string.Empty;
                    _trans.Text = string.Empty;
                    if (_trans.Visible)
                    {
                        _trans.Visible = false;
                        LayoutLabels();
                    }
                }
                return;
            }

            string key = prev + "\u0001" + current + "\u0001" + next + "\u0001" + trans;
            if (key == _lastKey) return;
            _lastKey = key;
            _cur.ForeColor = CurPrimary();
            _prev.Text = prev;
            _cur.Text = current;
            _next.Text = next;
            _trans.Text = trans;
            bool showTrans = trans.Length > 0;
            if (_trans.Visible != showTrans)
            {
                _trans.Visible = showTrans;
                LayoutLabels();
            }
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
                    _light = Str(json, "theme") == "light";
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
                json["theme"] = _light ? "light" : "dark";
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