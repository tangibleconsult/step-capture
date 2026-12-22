// A small Windows program for the end-to-end test. It prints where its controls are, then
// performs real mouse and keyboard input given on stdin: "click X Y [right|double]" or "keys TEXT".
using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

static class OrderForm
{
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] static extern void mouse_event(uint flags, uint x, uint y, uint data, UIntPtr extra);

    static void Press(uint down, uint up) { mouse_event(down, 0, 0, 0, UIntPtr.Zero); Thread.Sleep(40); mouse_event(up, 0, 0, 0, UIntPtr.Zero); }

    [STAThread]
    static void Main()
    {
        SetProcessDPIAware();
        var form = new Form { Text = "Acme Orders", ClientSize = new Size(560, 380), StartPosition = FormStartPosition.Manual, Location = new Point(120, 90), TopMost = true };
        int y = 24, tab = 0;
        Func<string, string, bool, TextBox> field = (label, id, secret) => {
            form.Controls.Add(new Label { Text = label, Left = 24, Top = y + 3, Width = 130, TabIndex = tab++ });
            var box = new TextBox { Name = id, Left = 170, Top = y, Width = 320, UseSystemPasswordChar = secret, TabIndex = tab++ };
            form.Controls.Add(box); y += 44; return box;
        };
        var customer = field("Customer name", "txtCustomer", false);
        var token = field("API key", "txtToken", false);
        var password = field("Login", "txtLogin", true);
        var list = new ListBox { Name = "lstItems", AccessibleName = "Items", Left = 170, Top = y, Width = 320, Height = 90, TabIndex = tab++ };
        list.Items.AddRange(new object[] { "Laptop", "Monitor", "Keyboard" });
        form.Controls.Add(list);
        var save = new Button { Name = "btnSave", Text = "Save order", Left = 170, Top = y + 110, Width = 140, Height = 34, TabIndex = tab++ };
        form.Controls.Add(save);

        form.Shown += delegate {
            foreach (Control c in new Control[] { customer, token, password, list, save })
            {
                Rectangle r = c.RectangleToScreen(c.ClientRectangle);
                Console.WriteLine(c.Name + " " + r.X + " " + r.Y + " " + r.Width + " " + r.Height);
            }
            Console.WriteLine("ready");
            new Thread(() => {
                string line;
                while ((line = Console.ReadLine()) != null)
                {
                    string[] p = line.Split(' ');
                    if (p[0] == "keys") SendKeys.SendWait(line.Substring(5));
                    if (p[0] == "click")
                    {
                        SetCursorPos(int.Parse(p[1]), int.Parse(p[2]));
                        Thread.Sleep(80);
                        string how = p.Length > 3 ? p[3] : "";
                        if (how == "right") Press(8, 16); else Press(2, 4);
                        if (how == "double") { Thread.Sleep(60); Press(2, 4); }
                    }
                    Console.WriteLine("done");
                }
                form.BeginInvoke(new Action(form.Close));
            }) { IsBackground = true }.Start();
        };
        Application.Run(form);
    }
}
