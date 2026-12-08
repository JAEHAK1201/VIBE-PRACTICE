// 독하닭 키우기 - 무설치 실행 파일
// 하는 일:
//  1) 같은 폴더의 index.html(게임)을 이 컴퓨터 안에서만 열리는 작은 서버로 보여 주고, Edge 앱 창으로 열어요.
//  2) 기록은 같은 폴더의 data\save.json에 저장해요.
//  3) 창을 닫거나 내려도 알림 영역(오른쪽 아래)에 남아서, 다른 프로그램에서 한
//     마우스 클릭(1번 = 경험치 1)과 키보드 입력(3번 = 경험치 1)을 세요.
//     몇 번 눌렀는지만 세고, 어떤 키를 눌렀는지는 저장하지도 보내지도 않아요.
//     매크로 프로그램이 만든 가짜 입력은 세지 않아요.
// 빌드: app\build.ps1 (Windows에 들어 있는 C# 컴파일러를 써서 따로 설치할 것이 없어요)

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

static class Launcher
{
    [DllImport("user32.dll", CharSet = CharSet.Auto)]
    static extern bool DestroyIcon(IntPtr handle);
    [DllImport("user32.dll")]
    static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);

    const string AppName = "독하닭 키우기";
    const int FirstPort = 17321, LastPort = 17360;
    // 자동 업데이트: 켜질 때와 3시간마다 이 주소의 최신 게임(index.html)을 받아 와요.
    // GitHub에 올리면 선생님들 PC에도 자동으로 들어가요. (GitHub 주소가 바뀌면 여기만 고치고 exe를 다시 만들어요)
    const string UpdateUrl = "https://jaehak1201.github.io/VIBE-PRACTICE/index.html";
    const int UpdateEveryHours = 3;
    static string indexPath;
    static string gameVersion = "";     // 지금 index.html의 지문(내용이 바뀌면 달라져요)
    static int updateNotice;            // 1 업데이트됨, 2 이미 최신, 3 확인 실패 (알림 아이콘에 말풍선으로 보여 줘요)
    static System.Threading.Timer updateTimer;

    static string baseDir, dataDir, savePath, pendingPath, runPath;
    static int port;
    static string token;
    static readonly object gate = new object();
    static int pending;          // 아직 게임에 넘겨주지 않은 경험치
    static int keyCount;         // 경험치 1이 되기 전까지 모은 키보드 입력 수
    static int pendingClicks, pendingKeys;   // 아직 게임에 넘겨주지 않은 클릭 수, 타자 수 (누적 기록용)
    static int keysPerXp = 3;    // 키보드 몇 번에 경험치 1 (게임 index.html의 KEYS_PER_XP가 알려 줘요)
    static bool dirty;
    static NotifyIcon tray;
    static int persistCounter;
    static InputCounter counter; // 창이 내려가 있어도 입력 횟수를 받는 보이지 않는 창

    [STAThread]
    static void Main()
    {
        baseDir = AppDomain.CurrentDomain.BaseDirectory;
        dataDir = Path.Combine(baseDir, "data");
        savePath = Path.Combine(dataDir, "save.json");
        pendingPath = Path.Combine(dataDir, "pending.txt");
        runPath = Path.Combine(dataDir, "running.txt");
        indexPath = Path.Combine(baseDir, "index.html");

        if (!File.Exists(indexPath) && !TryUpdate(8000))   // 게임 파일이 없으면 인터넷에서 한 번 받아 봐요
        {
            MessageBox.Show("같은 폴더에 index.html(게임 파일)이 없어요.\n폴더를 통째로 복사했는지 확인해 주세요.", AppName, MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return;
        }
        try { Directory.CreateDirectory(dataDir); }
        catch (Exception)
        {
            MessageBox.Show("이 폴더에는 기록을 저장할 수 없어요.\n바탕화면이나 D 드라이브처럼 쓸 수 있는 곳으로 폴더를 옮겨 주세요.", AppName, MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return;
        }

        bool created;
        string mutexName = "Local\\DokHaDak_" + ((uint)baseDir.ToLowerInvariant().GetHashCode()).ToString("x");
        using (Mutex mutex = new Mutex(true, mutexName, out created))
        {
            if (!created)
            {
                // 이미 켜져 있으면 게임 창만 다시 열어요
                string url = ReadRunningUrl();
                if (url != null) OpenUrl(url);
                return;
            }
            Run();
        }
    }

    static void Run()
    {
        LoadPending();
        token = Guid.NewGuid().ToString("N");
        TcpListener listener = null;
        for (int p = FirstPort; p <= LastPort && listener == null; p++)
        {
            try { listener = new TcpListener(IPAddress.Loopback, p); listener.Start(); port = p; }
            catch (SocketException) { listener = null; }
        }
        if (listener == null)
        {
            MessageBox.Show("게임을 열 수 있는 빈 통로(포트)를 찾지 못했어요. 컴퓨터를 다시 켠 뒤 실행해 주세요.", AppName, MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return;
        }
        try { File.WriteAllText(runPath, port + " " + token); } catch (Exception) { }

        Thread accept = new Thread(delegate ()
        {
            while (true)
            {
                TcpClient c;
                try { c = listener.AcceptTcpClient(); } catch (Exception) { return; }
                ThreadPool.QueueUserWorkItem(delegate (object o) { Handle((TcpClient)o); }, c);
            }
        });
        accept.IsBackground = true;
        accept.Start();

        Application.EnableVisualStyles();
        tray = new NotifyIcon();
        tray.Icon = MakeIcon();
        tray.Text = AppName;
        ContextMenuStrip menu = new ContextMenuStrip();
        menu.Items.Add("게임 열기", null, delegate { OpenGame(); });
        menu.Items.Add("업데이트 확인", null, delegate
        {
            ThreadPool.QueueUserWorkItem(delegate { updateNotice = TryUpdate(15000) ? 1 : (lastCheckOk ? 2 : 3); });
        });
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("종료 (경험치 쌓기 멈춤)", null, delegate { Application.Exit(); });
        tray.ContextMenuStrip = menu;
        tray.DoubleClick += delegate { OpenGame(); };
        tray.Visible = true;
        tray.ShowBalloonTip(6000, AppName, "게임 창을 닫거나 내려도 여기 닭 아이콘이 켜져 있으면, 다른 프로그램에서 클릭하고 타자 치는 만큼 경험치가 쌓여요.", ToolTipIcon.Info);
        counter = new InputCounter();

        System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer();
        timer.Interval = 1000;
        timer.Tick += delegate { Tick(); };
        timer.Start();

        Application.ApplicationExit += delegate
        {
            timer.Stop();
            counter.Dispose();
            SavePending();
            try { File.Delete(runPath); } catch (Exception) { }
            tray.Visible = false;
            try { listener.Stop(); } catch (Exception) { }
        };

        TryUpdate(3000);                // 켜질 때 한 번: 인터넷이 느리거나 안 되면 3초 뒤 있던 버전으로 그냥 열어요
        ComputeVersion();
        updateTimer = new System.Threading.Timer(delegate { if (TryUpdate(15000)) updateNotice = 1; },
            null, TimeSpan.FromHours(UpdateEveryHours), TimeSpan.FromHours(UpdateEveryHours));
        OpenGame();
        Application.Run();
    }

    /* ---------- 입력 한 번이 들어올 때마다 (InputCounter가 불러요) ---------- */
    static void CountInput(bool isClick)
    {
        if (GameIsInFront()) return;    // 게임 창을 보고 있을 땐 게임이 직접 세요 (두 번 세지 않게)
        lock (gate)
        {
            if (isClick) { pending++; pendingClicks++; }
            else
            {
                keyCount++;
                pendingKeys++;
                if (keyCount >= keysPerXp) { keyCount = 0; pending++; }
            }
            if (pending > 1000000) pending = 1000000;
            if (pendingClicks > 100000000) pendingClicks = 100000000;
            if (pendingKeys > 100000000) pendingKeys = 100000000;
            dirty = true;
        }
    }
    static bool GameIsInFront()
    {
        StringBuilder sb = new StringBuilder(256);
        GetWindowText(GetForegroundWindow(), sb, sb.Capacity);
        return sb.ToString().StartsWith(AppName);
    }

    /* ---------- 1초마다: 알림 아이콘 글자를 고치고, 가끔 파일에 남겨 둬요 ---------- */
    static void Tick()
    {
        int shown;
        lock (gate)
        {
            shown = pending;
            persistCounter++;
            if (dirty && persistCounter >= 10) { persistCounter = 0; SavePendingLocked(); }
        }
        string text = AppName + (shown > 0 ? " - 쌓인 경험치 " + shown : "");
        if (tray.Text != text) tray.Text = text;
        int notice = Interlocked.Exchange(ref updateNotice, 0);
        if (notice == 1) tray.ShowBalloonTip(5000, AppName, "새 버전으로 업데이트했어요. 열려 있는 게임 창도 곧 새 버전으로 바뀌어요.", ToolTipIcon.Info);
        else if (notice == 2) tray.ShowBalloonTip(4000, AppName, "이미 최신 버전이에요.", ToolTipIcon.Info);
        else if (notice == 3) tray.ShowBalloonTip(4000, AppName, "인터넷에 연결할 수 없어 업데이트를 확인하지 못했어요.", ToolTipIcon.Warning);
    }

    /* ---------- 자동 업데이트: 최신 index.html을 받아서, 진짜 이 게임 파일이 맞을 때만 바꿔 끼워요 ---------- */
    static volatile bool lastCheckOk;
    static readonly object updateGate = new object();
    static bool TryUpdate(int timeoutMs)
    {
        lock (updateGate)
        {
            lastCheckOk = false;
            try
            {
                ServicePointManager.SecurityProtocol |= (SecurityProtocolType)3072;   // TLS 1.2
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(UpdateUrl + "?_=" + DateTime.UtcNow.Ticks);
                req.Timeout = timeoutMs;
                req.ReadWriteTimeout = timeoutMs;
                req.UserAgent = "DokHaDak-Launcher";
                req.Headers.Add("Cache-Control", "no-cache");
                byte[] data;
                using (HttpWebResponse res = (HttpWebResponse)req.GetResponse())
                using (Stream rs = res.GetResponseStream())
                using (MemoryStream ms = new MemoryStream())
                {
                    if (res.StatusCode != HttpStatusCode.OK) return false;
                    byte[] chunk = new byte[65536];
                    int n;
                    while ((n = rs.Read(chunk, 0, chunk.Length)) > 0)
                    {
                        ms.Write(chunk, 0, n);
                        if (ms.Length > 5 * 1024 * 1024) return false;
                    }
                    data = ms.ToArray();
                }
                string text = Encoding.UTF8.GetString(data);
                // 이 게임이 맞는지, 앱 모드를 지원하는 버전인지, 끝까지 다 받았는지 확인해요
                if (data.Length < 10000 || !text.Contains("<title>" + AppName + "</title>") || !text.Contains("APP_TOKEN") || !text.TrimEnd().EndsWith("</html>")) return false;
                lastCheckOk = true;
                if (File.Exists(indexPath) && SameBytes(File.ReadAllBytes(indexPath), data)) return false;
                string tmp = indexPath + ".new";
                File.WriteAllBytes(tmp, data);
                if (!File.Exists(indexPath)) File.Move(tmp, indexPath);
                else
                {
                    try { File.Replace(tmp, indexPath, indexPath + ".bak"); }   // 바로 전 버전은 index.html.bak으로 남겨요
                    catch (Exception) { File.Copy(tmp, indexPath, true); File.Delete(tmp); }
                }
                ComputeVersion();
                return true;
            }
            catch (Exception) { return false; }
        }
    }
    static bool SameBytes(byte[] a, byte[] b)
    {
        if (a.Length != b.Length) return false;
        for (int i = 0; i < a.Length; i++) if (a[i] != b[i]) return false;
        return true;
    }
    static void ComputeVersion()
    {
        try
        {
            using (System.Security.Cryptography.SHA1 sha = System.Security.Cryptography.SHA1.Create())
                gameVersion = BitConverter.ToString(sha.ComputeHash(File.ReadAllBytes(indexPath))).Replace("-", "").Substring(0, 12);
        }
        catch (Exception) { }
    }

    static void LoadPending()
    {
        try
        {
            string[] parts = File.ReadAllText(pendingPath).Trim().Split(' ');
            int v;
            if (parts.Length > 0 && int.TryParse(parts[0], out v) && v >= 0) pending = Math.Min(v, 1000000);
            if (parts.Length > 1 && int.TryParse(parts[1], out v) && v >= 1 && v <= 100) keysPerXp = v;
            if (parts.Length > 2 && int.TryParse(parts[2], out v) && v >= 0) keyCount = Math.Min(v, keysPerXp - 1);
            if (parts.Length > 3 && int.TryParse(parts[3], out v) && v >= 0) pendingClicks = Math.Min(v, 100000000);
            if (parts.Length > 4 && int.TryParse(parts[4], out v) && v >= 0) pendingKeys = Math.Min(v, 100000000);
        }
        catch (Exception) { }
    }
    static void SavePending() { lock (gate) { SavePendingLocked(); } }
    static void SavePendingLocked()
    {
        try { File.WriteAllText(pendingPath, pending + " " + keysPerXp + " " + keyCount + " " + pendingClicks + " " + pendingKeys); dirty = false; } catch (Exception) { }
    }

    /* ---------- 보이지 않는 창: Windows의 "Raw Input"으로 다른 프로그램을 쓸 때의 입력도 받아요 ----------
       키보드는 "눌림"만 세고(꾹 누르고 있어 자동 반복되는 것은 1번), 마우스는 왼쪽/오른쪽/가운데 버튼 눌림만 세요.
       어떤 키였는지는 반복 입력을 거르는 데만 잠깐 쓰고 어디에도 남기지 않아요. */
    sealed class InputCounter : NativeWindow, IDisposable
    {
        [StructLayout(LayoutKind.Sequential)]
        struct RAWINPUTDEVICE { public ushort usUsagePage; public ushort usUsage; public uint dwFlags; public IntPtr hwndTarget; }
        [StructLayout(LayoutKind.Sequential)]
        struct RAWINPUTHEADER { public uint dwType; public uint dwSize; public IntPtr hDevice; public IntPtr wParam; }
        [DllImport("user32.dll", SetLastError = true)]
        static extern bool RegisterRawInputDevices(RAWINPUTDEVICE[] devices, uint count, uint size);
        [DllImport("user32.dll")]
        static extern uint GetRawInputData(IntPtr hRawInput, uint command, IntPtr data, ref uint size, uint headerSize);

        const int WM_INPUT = 0x00FF;
        const uint RID_INPUT = 0x10000003, RIDEV_INPUTSINK = 0x00000100, RIDEV_REMOVE = 0x00000001;
        const uint RIM_TYPEMOUSE = 0, RIM_TYPEKEYBOARD = 1;
        const ushort RI_KEY_BREAK = 1;
        const ushort MOUSE_DOWNS = 0x0001 | 0x0004 | 0x0010;   // 왼쪽, 오른쪽, 가운데 버튼 눌림
        readonly bool[] held = new bool[256];
        readonly int headerSize = Marshal.SizeOf(typeof(RAWINPUTHEADER));
        IntPtr buffer = Marshal.AllocHGlobal(256);
        uint bufferSize = 256;

        public InputCounter()
        {
            CreateHandle(new CreateParams());
            Register(RIDEV_INPUTSINK, Handle);
        }
        void Register(uint flags, IntPtr target)
        {
            RAWINPUTDEVICE[] d = new RAWINPUTDEVICE[2];
            d[0].usUsagePage = 1; d[0].usUsage = 6; d[0].dwFlags = flags; d[0].hwndTarget = target;   // 키보드
            d[1].usUsagePage = 1; d[1].usUsage = 2; d[1].dwFlags = flags; d[1].hwndTarget = target;   // 마우스
            RegisterRawInputDevices(d, 2, (uint)Marshal.SizeOf(typeof(RAWINPUTDEVICE)));
        }
        protected override void WndProc(ref Message m)
        {
            if (m.Msg == WM_INPUT) { try { Read(m.LParam); } catch (Exception) { } }
            base.WndProc(ref m);
        }
        void Read(IntPtr hRaw)
        {
            uint size = 0;
            GetRawInputData(hRaw, RID_INPUT, IntPtr.Zero, ref size, (uint)headerSize);
            if (size == 0) return;
            if (size > bufferSize) { Marshal.FreeHGlobal(buffer); buffer = Marshal.AllocHGlobal((int)size); bufferSize = size; }
            if (GetRawInputData(hRaw, RID_INPUT, buffer, ref size, (uint)headerSize) == unchecked((uint)-1)) return;
            RAWINPUTHEADER h = (RAWINPUTHEADER)Marshal.PtrToStructure(buffer, typeof(RAWINPUTHEADER));
            if (h.hDevice == IntPtr.Zero) return;           // 프로그램이 만든 가짜 입력(매크로 등)은 세지 않아요
            IntPtr data = IntPtr.Add(buffer, headerSize);
            if (h.dwType == RIM_TYPEKEYBOARD)
            {
                ushort flags = (ushort)Marshal.ReadInt16(data, 2);
                int vkey = (ushort)Marshal.ReadInt16(data, 6) & 0xFF;
                bool up = (flags & RI_KEY_BREAK) != 0;
                if (up) { held[vkey] = false; return; }
                if (held[vkey]) return;                    // 꾹 누르고 있는 동안의 자동 반복은 1번으로
                held[vkey] = true;
                CountInput(false);
            }
            else if (h.dwType == RIM_TYPEMOUSE)
            {
                ushort buttons = (ushort)Marshal.ReadInt16(data, 4);
                for (ushort bit = 1; bit != 0 && bit <= 0x10; bit <<= 1)
                    if ((buttons & bit & MOUSE_DOWNS) != 0) CountInput(true);
            }
        }
        public void Dispose()
        {
            Register(RIDEV_REMOVE, IntPtr.Zero);
            DestroyHandle();
            if (buffer != IntPtr.Zero) { Marshal.FreeHGlobal(buffer); buffer = IntPtr.Zero; }
        }
    }
    /* ---------- 게임 창 열기: Edge 앱 창, 없으면 기본 브라우저 ---------- */
    static void OpenGame() { OpenUrl("http://127.0.0.1:" + port + "/?t=" + token); }
    static string ReadRunningUrl()
    {
        try
        {
            string[] parts = File.ReadAllText(runPath).Trim().Split(' ');
            if (parts.Length == 2) return "http://127.0.0.1:" + parts[0] + "/?t=" + parts[1];
        }
        catch (Exception) { }
        return null;
    }
    static void OpenUrl(string url)
    {
        string[] edges = {
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), @"Microsoft\Edge\Application\msedge.exe"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"Microsoft\Edge\Application\msedge.exe")
        };
        foreach (string e in edges)
        {
            if (File.Exists(e))
            {
                try { Process.Start(e, "--app=\"" + url + "\" --window-size=540,880"); return; } catch (Exception) { }
            }
        }
        try { Process.Start(url); } catch (Exception) { }
    }

    /* ---------- 아주 작은 웹 서버 (이 컴퓨터 안에서만 접속돼요) ---------- */
    static void Handle(TcpClient client)
    {
        using (client)
        {
            try
            {
                NetworkStream s = client.GetStream();
                s.ReadTimeout = 5000;
                MemoryStream head = new MemoryStream();
                int b;
                while ((b = s.ReadByte()) != -1)      // 빈 줄(\r\n\r\n)이 나올 때까지가 요청 머리말이에요
                {
                    head.WriteByte((byte)b);
                    long L = head.Length;
                    if (L > 16384) return;
                    byte[] hb = head.GetBuffer();
                    if (L >= 4 && hb[L - 4] == 13 && hb[L - 3] == 10 && hb[L - 2] == 13 && hb[L - 1] == 10) break;
                }
                string[] lines = Encoding.UTF8.GetString(head.ToArray()).Split(new[] { "\r\n" }, StringSplitOptions.None);
                string[] first = lines[0].Split(' ');
                if (first.Length < 2) return;
                string method = first[0], target = first[1];
                int length = 0;
                string host = "";
                for (int i = 1; i < lines.Length; i++)
                {
                    int colon = lines[i].IndexOf(':');
                    if (colon <= 0) continue;
                    string name = lines[i].Substring(0, colon).Trim().ToLowerInvariant();
                    string value = lines[i].Substring(colon + 1).Trim();
                    if (name == "content-length") int.TryParse(value, out length);
                    if (name == "host") host = value.ToLowerInvariant();
                }
                // 다른 사이트가 주소를 속여 들어오는 것을 막아요
                if (host != "127.0.0.1:" + port && host != "localhost:" + port) { Send(s, 403, "text/plain", "forbidden"); return; }
                if (length < 0 || length > 20 * 1024 * 1024) { Send(s, 413, "text/plain", "too large"); return; }
                byte[] body = new byte[length];
                int got = 0;
                while (got < length)
                {
                    int n = s.Read(body, got, length - got);
                    if (n <= 0) break;
                    got += n;
                }

                string path = target, query = "";
                int q = target.IndexOf('?');
                if (q >= 0) { path = target.Substring(0, q); query = target.Substring(q + 1); }
                Dictionary<string, string> args = ParseQuery(query);

                if (method == "GET" && (path == "/" || path == "/index.html"))
                {
                    Send(s, 200, "text/html; charset=utf-8", File.ReadAllBytes(indexPath));
                    return;
                }
                if (!path.StartsWith("/api/")) { Send(s, 404, "text/plain", "not found"); return; }
                string t;
                if (!args.TryGetValue("t", out t) || t != token) { Send(s, 403, "text/plain", "forbidden"); return; }

                if (method == "GET" && path == "/api/load")
                {
                    string json = "{}";
                    lock (gate) { if (File.Exists(savePath)) json = File.ReadAllText(savePath, Encoding.UTF8); }
                    Send(s, 200, "application/json; charset=utf-8", json);
                }
                else if (method == "POST" && path == "/api/save")
                {
                    string json = Encoding.UTF8.GetString(body, 0, got).Trim();
                    if (!json.StartsWith("{") || !json.EndsWith("}")) { Send(s, 400, "text/plain", "bad data"); return; }
                    lock (gate)
                    {
                        string tmp = savePath + ".tmp";
                        File.WriteAllText(tmp, json, new UTF8Encoding(false));
                        if (!File.Exists(savePath)) File.Move(tmp, savePath);
                        else
                        {
                            try { File.Replace(tmp, savePath, savePath + ".bak"); }   // 바로 전 기록은 save.json.bak으로 남겨요
                            catch (Exception) { File.Copy(tmp, savePath, true); File.Delete(tmp); }   // USB 등에서 Replace가 안 될 때
                        }
                    }
                    Send(s, 200, "application/json", "{\"ok\":true}");
                }
                else if (method == "GET" && path == "/api/tick")
                {
                    int give, giveClicks, giveKeys;
                    lock (gate)
                    {
                        string v;
                        int r;
                        if (args.TryGetValue("keys", out v) && int.TryParse(v, out r) && r >= 1 && r <= 100 && r != keysPerXp) { keysPerXp = r; keyCount = Math.Min(keyCount, keysPerXp - 1); dirty = true; }
                        give = pending; giveClicks = pendingClicks; giveKeys = pendingKeys;
                        if (pending > 0 || pendingClicks > 0 || pendingKeys > 0) { pending = 0; pendingClicks = 0; pendingKeys = 0; dirty = true; }
                        if (dirty) SavePendingLocked();
                    }
                    Send(s, 200, "application/json", "{\"pending\":" + give + ",\"clicks\":" + giveClicks + ",\"keys\":" + giveKeys + ",\"ver\":\"" + gameVersion + "\"}");
                }
                else Send(s, 404, "text/plain", "not found");
            }
            catch (Exception) { }
        }
    }

    static Dictionary<string, string> ParseQuery(string query)
    {
        Dictionary<string, string> d = new Dictionary<string, string>();
        foreach (string pair in query.Split('&'))
        {
            if (pair.Length == 0) continue;
            int eq = pair.IndexOf('=');
            string k = eq < 0 ? pair : pair.Substring(0, eq);
            string v = eq < 0 ? "" : pair.Substring(eq + 1);
            try { d[Uri.UnescapeDataString(k)] = Uri.UnescapeDataString(v.Replace('+', ' ')); } catch (Exception) { }
        }
        return d;
    }

    static void Send(Stream s, int code, string type, string text) { Send(s, code, type, Encoding.UTF8.GetBytes(text)); }
    static void Send(Stream s, int code, string type, byte[] data)
    {
        string status = code == 200 ? "OK" : code == 403 ? "Forbidden" : code == 404 ? "Not Found" : "Error";
        string header = "HTTP/1.1 " + code + " " + status + "\r\n" +
            "Content-Type: " + type + "\r\n" +
            "Content-Length: " + data.Length + "\r\n" +
            "Cache-Control: no-store\r\n" +
            "X-Content-Type-Options: nosniff\r\n" +
            "Connection: close\r\n\r\n";
        byte[] h = Encoding.ASCII.GetBytes(header);
        s.Write(h, 0, h.Length);
        s.Write(data, 0, data.Length);
        s.Flush();
    }

    /* ---------- 알림 영역 아이콘: 노란 바탕에 닭 ---------- */
    static Icon MakeIcon()
    {
        using (Bitmap bmp = new Bitmap(32, 32))
        {
            using (Graphics g = Graphics.FromImage(bmp))
            {
                g.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
                g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
                g.Clear(Color.Transparent);
                using (SolidBrush bg = new SolidBrush(Color.FromArgb(255, 210, 63))) g.FillRectangle(bg, 1, 1, 30, 30);
                using (Pen border = new Pen(Color.FromArgb(11, 6, 24), 2)) g.DrawRectangle(border, 1, 1, 29, 29);
                using (Font f = new Font("Segoe UI Emoji", 15f, FontStyle.Regular, GraphicsUnit.Pixel))
                using (SolidBrush ink = new SolidBrush(Color.FromArgb(11, 6, 24)))
                {
                    StringFormat sf = new StringFormat();
                    sf.Alignment = StringAlignment.Center;
                    sf.LineAlignment = StringAlignment.Center;
                    g.DrawString("\U0001F414", f, ink, new RectangleF(0, 1, 32, 32), sf);
                }
            }
            IntPtr h = bmp.GetHicon();
            Icon icon = (Icon)Icon.FromHandle(h).Clone();
            DestroyIcon(h);
            return icon;
        }
    }
}
