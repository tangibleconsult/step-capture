// StepCapture UI helper for Windows. Answers "what is on screen here?" using UI Automation.
// Reads one JSON request per line on stdin and writes one JSON reply per line on stdout.
//   {"id":1,"cmd":"at","x":10,"y":20}   control and window under a point
//   {"id":2,"cmd":"focused"}            focused control and its value (remembered for "value")
//   {"id":3,"cmd":"value"}              value of the remembered control, read again, with its "ref"
//   {"id":4,"cmd":"fields","hwnd":123}  text fields in a window, for redaction
// Built with the C# compiler that ships with Windows, so keep to C# 5.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Automation;

static class UiaHelper
{
    const int MaxValue = 2000;
    static readonly object OutLock = new object();
    static readonly object FocusLock = new object();
    static AutomationElement remembered;
    static TextWriter output;

    [StructLayout(LayoutKind.Sequential)] struct POINT { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)] struct RECT { public int L, T, R, B; }
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out RECT r);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd, StringBuilder s, int max);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder s, int max);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr hwnd, int attr, out RECT r, int size);
    [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr h, int flags, StringBuilder s, ref int size);

    static void Main()
    {
        // Physical pixels everywhere, to match the input hook and the captured frames.
        try { if (!SetProcessDpiAwarenessContext(new IntPtr(-4))) SetProcessDPIAware(); }
        catch (EntryPointNotFoundException) { SetProcessDPIAware(); }

        output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true };
        var input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
        string line;
        while ((line = input.ReadLine()) != null)
        {
            string request = line;
            ThreadPool.QueueUserWorkItem(delegate { Handle(request); });
        }
    }

    static void Handle(string line)
    {
        var json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
        var reply = new Dictionary<string, object>();
        try
        {
            var req = json.Deserialize<Dictionary<string, object>>(line);
            reply["id"] = req["id"];
            try { Answer(req, reply); }
            catch (COMException) { Thread.Sleep(50); Answer(req, reply); } // programs that are busy fail the first call
        }
        catch (Exception e) { reply["error"] = e.GetType().Name + ": " + e.Message; }
        lock (OutLock) output.WriteLine(json.Serialize(reply));
    }

    static void Answer(Dictionary<string, object> req, Dictionary<string, object> reply)
    {
        switch ((string)req["cmd"])
        {
            case "at": At(Convert.ToInt32(req["x"]), Convert.ToInt32(req["y"]), reply); break;
            case "focused": Focused(reply); break;
            case "value": Value(reply); break;
            case "fields": Fields(new IntPtr(Convert.ToInt64(req["hwnd"])), reply); break;
        }
    }

    static void At(int x, int y, Dictionary<string, object> reply)
    {
        IntPtr hwnd = GetAncestor(WindowFromPoint(new POINT { X = x, Y = y }), 2 /* GA_ROOT */);
        reply["win"] = Window(hwnd);
        reply["fg"] = Window(GetForegroundWindow());
        AutomationElement el = AutomationElement.FromPoint(new System.Windows.Point(x, y));
        reply["el"] = Describe(Interactive(el));
    }

    static void Focused(Dictionary<string, object> reply)
    {
        AutomationElement el = AutomationElement.FocusedElement;
        lock (FocusLock) remembered = el;
        reply["fg"] = Window(GetForegroundWindow());
        reply["el"] = Describe(el);
        reply["value"] = ReadValue(el);
    }

    static void Value(Dictionary<string, object> reply)
    {
        AutomationElement el;
        lock (FocusLock) el = remembered;
        if (el == null) return;
        reply["ref"] = Ref(el);
        reply["value"] = ReadValue(el);
    }

    static void Fields(IntPtr hwnd, Dictionary<string, object> reply)
    {
        // Looked up before the cache is active: an element from a None-mode cache can't be searched.
        AutomationElement window = AutomationElement.FromHandle(hwnd);
        var cache = new CacheRequest { AutomationElementMode = AutomationElementMode.None };
        cache.Add(AutomationElement.NameProperty);
        cache.Add(AutomationElement.AutomationIdProperty);
        cache.Add(AutomationElement.IsPasswordProperty);
        cache.Add(AutomationElement.IsOffscreenProperty);
        cache.Add(AutomationElement.BoundingRectangleProperty);
        var list = new List<object>();
        using (cache.Activate())
        {
            var found = window.FindAll(TreeScope.Descendants,
                new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Edit));
            foreach (AutomationElement el in found)
            {
                if (el.Cached.IsOffscreen || el.Cached.BoundingRectangle.IsEmpty) continue;
                list.Add(new Dictionary<string, object> {
                    { "name", el.Cached.Name }, { "autoId", el.Cached.AutomationId },
                    { "password", el.Cached.IsPassword }, { "rect", Rect(el.Cached.BoundingRectangle) } });
            }
        }
        reply["fields"] = list;
    }

    // A click often lands on the text or icon inside a button; report the button.
    static AutomationElement Interactive(AutomationElement el)
    {
        AutomationElement cur = el;
        for (int i = 0; i < 5 && cur != null; i++)
        {
            if (IsInteractive(cur.Current.ControlType)) return cur;
            cur = TreeWalker.ControlViewWalker.GetParent(cur);
        }
        return el;
    }

    static bool IsInteractive(ControlType t)
    {
        return t == ControlType.Button || t == ControlType.SplitButton || t == ControlType.CheckBox
            || t == ControlType.RadioButton || t == ControlType.ComboBox || t == ControlType.Edit
            || t == ControlType.Hyperlink || t == ControlType.ListItem || t == ControlType.MenuItem
            || t == ControlType.TabItem || t == ControlType.TreeItem || t == ControlType.DataItem
            || t == ControlType.HeaderItem || t == ControlType.Slider || t == ControlType.Spinner
            || t == ControlType.Document;
    }

    static Dictionary<string, object> Describe(AutomationElement el)
    {
        if (el == null) return null;
        var c = el.Current;
        string name = c.Name;
        if (string.IsNullOrEmpty(name))
        {
            try { if (c.LabeledBy != null) name = c.LabeledBy.Current.Name; } catch (Exception) { }
        }
        if (string.IsNullOrEmpty(name)) name = c.HelpText;
        return new Dictionary<string, object> {
            { "type", c.ControlType.ProgrammaticName.Replace("ControlType.", "") },
            { "name", name }, { "autoId", c.AutomationId }, { "password", c.IsPassword },
            { "ref", Ref(el) },
            { "rect", c.BoundingRectangle.IsEmpty ? null : Rect(c.BoundingRectangle) } };
    }

    static string Ref(AutomationElement el)
    {
        int[] id = el.GetRuntimeId();
        return id == null ? "" : string.Join(".", id);
    }

    static string ReadValue(AutomationElement el)
    {
        // Whole documents are not "what was typed", and passwords must never be read.
        if (el.Current.IsPassword || el.Current.ControlType == ControlType.Document) return null;
        object p;
        if (!el.TryGetCurrentPattern(ValuePattern.Pattern, out p)) return null;
        string v = ((ValuePattern)p).Current.Value ?? "";
        return v.Length > MaxValue ? v.Substring(0, MaxValue) : v;
    }

    static Dictionary<string, object> Window(IntPtr hwnd)
    {
        if (hwnd == IntPtr.Zero) return null;
        RECT r;
        // Without the invisible resize border that GetWindowRect includes.
        if (DwmGetWindowAttribute(hwnd, 9, out r, Marshal.SizeOf(typeof(RECT))) != 0) GetWindowRect(hwnd, out r);
        var title = new StringBuilder(512);
        GetWindowText(hwnd, title, title.Capacity);
        var cls = new StringBuilder(256);
        GetClassName(hwnd, cls, cls.Capacity);
        uint pid;
        GetWindowThreadProcessId(hwnd, out pid);
        string c = cls.ToString();
        return new Dictionary<string, object> {
            { "hwnd", hwnd.ToInt64() }, { "pid", pid }, { "title", title.ToString() }, { "app", AppName(pid, title.ToString()) },
            { "shell", c == "Shell_TrayWnd" || c == "Shell_SecondaryTrayWnd" || c == "Progman" || c == "WorkerW" },
            { "rect", new Dictionary<string, object> { { "x", r.L }, { "y", r.T }, { "w", r.R - r.L }, { "h", r.B - r.T } } } };
    }

    static string AppName(uint pid, string title)
    {
        IntPtr h = OpenProcess(0x1000 /* QUERY_LIMITED_INFORMATION */, false, pid);
        if (h == IntPtr.Zero) return "";
        try
        {
            var path = new StringBuilder(1024);
            int size = path.Capacity;
            if (!QueryFullProcessImageName(h, 0, path, ref size)) return "";
            string file = path.ToString();
            // Store apps are all hosted by this one process; their title is the app's name.
            if (file.EndsWith("ApplicationFrameHost.exe", StringComparison.OrdinalIgnoreCase)) return title;
            string desc = FileVersionInfo.GetVersionInfo(file).FileDescription;
            return string.IsNullOrWhiteSpace(desc) ? Path.GetFileNameWithoutExtension(file) : desc.Trim();
        }
        catch (Exception) { return ""; }
        finally { CloseHandle(h); }
    }

    static Dictionary<string, object> Rect(System.Windows.Rect r)
    {
        return new Dictionary<string, object> { { "x", r.X }, { "y", r.Y }, { "w", r.Width }, { "h", r.Height } };
    }
}
