using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Windows.Forms;
using Microsoft.Win32;

namespace PhoneListenerSetup
{
    internal static class Program
    {
        public const string AppTitle = "手机听筒";
        public const string Version = "1.1.0";

        public static string DefaultDir()
        {
            return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Programs\ToneferryPhoneListener");
        }

        [STAThread]
        private static void Main(string[] args)
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            string dir = DefaultDir();
            bool silent = false, noLaunch = false, shortcuts = true, registry = true;
            foreach (string a in args)
            {
                string s = a.Trim();
                if (s.Equals("--silent", StringComparison.OrdinalIgnoreCase) || s.Equals("/S", StringComparison.OrdinalIgnoreCase)) silent = true;
                else if (s.Equals("--no-launch", StringComparison.OrdinalIgnoreCase)) noLaunch = true;
                else if (s.Equals("--no-shortcut", StringComparison.OrdinalIgnoreCase)) shortcuts = false;
                else if (s.Equals("--no-registry", StringComparison.OrdinalIgnoreCase)) registry = false;
                else if (s.StartsWith("--dir=", StringComparison.OrdinalIgnoreCase)) dir = s.Substring(6).Trim('"');
            }

            if (silent)
            {
                try
                {
                    Install(dir, shortcuts, registry, null);
                }
                catch (Exception ex)
                {
                    Console.Error.WriteLine(ex.ToString());
                    Environment.Exit(1);
                }
                if (!noLaunch) LaunchApp(dir);
                return;
            }
            Application.Run(new InstallerForm(dir, noLaunch));
        }

        public static void Install(string dir, bool shortcuts, bool registry, Action<int, string> report)
        {
            if (report != null) report(0, "正在创建安装目录…");
            Directory.CreateDirectory(dir);
            byte[] buffer = new byte[262144];
            using (Stream res = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip"))
            {
                if (res == null) throw new Exception("安装包损坏：找不到内置 payload.zip");
                using (ZipArchive zip = new ZipArchive(res, ZipArchiveMode.Read))
                {
                    int total = 0;
                    foreach (ZipArchiveEntry e0 in zip.Entries) { if (!e0.FullName.EndsWith("/")) total++; }
                    int i = 0;
                    foreach (ZipArchiveEntry e in zip.Entries)
                    {
                        string rel = e.FullName.Replace('/', '\\');
                        if (rel.EndsWith("\\")) continue;
                        i++;
                        string dest = Path.Combine(dir, rel);
                        Directory.CreateDirectory(Path.GetDirectoryName(dest));
                        if (report != null) report((int)((i - 1) * 88.0 / Math.Max(1, total)), "正在解压 " + Path.GetFileName(dest) + " …");
                        using (Stream ins = e.Open())
                        using (FileStream outs = new FileStream(dest, FileMode.Create, FileAccess.Write))
                        {
                            int n;
                            while ((n = ins.Read(buffer, 0, buffer.Length)) > 0) outs.Write(buffer, 0, n);
                        }
                    }
                }
            }
            if (shortcuts)
            {
                if (report != null) report(92, "正在创建快捷方式…");
                CreateShortcuts(dir);
            }
            if (registry)
            {
                if (report != null) report(96, "正在写入卸载信息…");
                RegisterUninstall(dir);
            }
            if (report != null) report(100, "安装完成");
        }

        public static void CreateShortcuts(string dir)
        {
            Type t = Type.GetTypeFromProgID("WScript.Shell");
            dynamic sh = Activator.CreateInstance(t);
            string desktop = (string)sh.SpecialFolders("Desktop");
            string programs = (string)sh.SpecialFolders("Programs");
            string wscript = Path.Combine(Environment.SystemDirectory, "wscript.exe");
            string args = "\"" + Path.Combine(dir, "launch.vbs") + "\"";
            string icon = Path.Combine(dir, "toneferry-icon.ico") + ",0";
            string[] targets = new string[] { Path.Combine(desktop, "手机听筒.lnk"), Path.Combine(programs, "手机听筒.lnk") };
            foreach (string lnkPath in targets)
            {
                dynamic lnk = sh.CreateShortcut(lnkPath);
                lnk.TargetPath = wscript;
                lnk.Arguments = args;
                lnk.WorkingDirectory = dir;
                lnk.IconLocation = icon;
                lnk.Description = "手机当电脑扬声器";
                lnk.Save();
            }
        }

        public static void RegisterUninstall(string dir)
        {
            using (RegistryKey k = Registry.CurrentUser.CreateSubKey(@"Software\Microsoft\Windows\CurrentVersion\Uninstall\ToneferryPhoneListener"))
            {
                if (k == null) return;
                k.SetValue("DisplayName", "手机听筒");
                k.SetValue("DisplayVersion", Version);
                k.SetValue("Publisher", "3088302316");
                k.SetValue("InstallLocation", dir);
                k.SetValue("DisplayIcon", Path.Combine(dir, "toneferry-icon.ico"));
                k.SetValue("UninstallString", "powershell.exe -NoProfile -ExecutionPolicy Bypass -File \"" + Path.Combine(dir, "uninstall.ps1") + "\"");
                k.SetValue("NoModify", 1, RegistryValueKind.DWord);
                k.SetValue("NoRepair", 1, RegistryValueKind.DWord);
            }
        }

        public static void LaunchApp(string dir)
        {
            string wscript = Path.Combine(Environment.SystemDirectory, "wscript.exe");
            ProcessStartInfo psi = new ProcessStartInfo(wscript, "\"" + Path.Combine(dir, "launch.vbs") + "\"");
            psi.WorkingDirectory = dir;
            psi.UseShellExecute = false;
            Process.Start(psi);
        }
    }

    internal class InstallerForm : Form
    {
        private string installDir;
        private bool noLaunch;
        private bool installed = false;
        private TextBox txtDir;
        private Button btnBrowse;
        private Button btnMain;
        private ProgressBar bar;
        private Label lblStatus;

        public InstallerForm(string dir, bool noLaunch)
        {
            this.installDir = dir;
            this.noLaunch = noLaunch;
            this.Text = "手机听筒 安装程序";
            this.ClientSize = new Size(480, 300);
            this.FormBorderStyle = FormBorderStyle.FixedSingle;
            this.MaximizeBox = false;
            this.StartPosition = FormStartPosition.CenterScreen;
            this.Font = new Font("Microsoft YaHei UI", 9F);
            this.BackColor = Color.FromArgb(250, 250, 252);

            Label title = new Label();
            title.Text = "手机听筒";
            title.Font = new Font("Microsoft YaHei UI", 20F, FontStyle.Bold);
            title.ForeColor = Color.FromArgb(20, 50, 79);
            title.AutoSize = true;
            title.Location = new Point(24, 20);
            this.Controls.Add(title);

            Label sub = new Label();
            sub.Text = "把手机当作电脑的无线扬声器 · 单文件安装版 " + Program.Version;
            sub.ForeColor = Color.FromArgb(100, 106, 115);
            sub.AutoSize = true;
            sub.Location = new Point(26, 66);
            this.Controls.Add(sub);

            Label ldir = new Label();
            ldir.Text = "安装到：";
            ldir.AutoSize = true;
            ldir.Location = new Point(26, 106);
            this.Controls.Add(ldir);

            txtDir = new TextBox();
            txtDir.Text = dir;
            txtDir.Location = new Point(92, 102);
            txtDir.Size = new Size(300, 26);
            this.Controls.Add(txtDir);

            btnBrowse = new Button();
            btnBrowse.Text = "浏览…";
            btnBrowse.Location = new Point(398, 101);
            btnBrowse.Size = new Size(58, 27);
            btnBrowse.Click += new EventHandler(OnBrowse);
            this.Controls.Add(btnBrowse);

            bar = new ProgressBar();
            bar.Location = new Point(28, 190);
            bar.Size = new Size(424, 20);
            bar.Minimum = 0;
            bar.Maximum = 100;
            this.Controls.Add(bar);

            lblStatus = new Label();
            lblStatus.Text = "点击「开始安装」。装好后桌面和开始菜单会出现「手机听筒」图标。";
            lblStatus.ForeColor = Color.FromArgb(100, 106, 115);
            lblStatus.Location = new Point(28, 214);
            lblStatus.Size = new Size(430, 24);
            lblStatus.AutoEllipsis = true;
            this.Controls.Add(lblStatus);

            btnMain = new Button();
            btnMain.Text = "开始安装";
            btnMain.Location = new Point(28, 246);
            btnMain.Size = new Size(424, 38);
            btnMain.FlatStyle = FlatStyle.Flat;
            btnMain.FlatAppearance.BorderSize = 0;
            btnMain.BackColor = Color.FromArgb(20, 50, 79);
            btnMain.ForeColor = Color.White;
            btnMain.Font = new Font("Microsoft YaHei UI", 10F, FontStyle.Bold);
            btnMain.Click += new EventHandler(OnMainClick);
            this.Controls.Add(btnMain);
        }

        private void OnBrowse(object sender, EventArgs e)
        {
            using (FolderBrowserDialog dlg = new FolderBrowserDialog())
            {
                dlg.Description = "选择安装目录";
                dlg.SelectedPath = installDir;
                if (dlg.ShowDialog(this) == DialogResult.OK)
                {
                    installDir = dlg.SelectedPath;
                    txtDir.Text = installDir;
                }
            }
        }

        private void OnMainClick(object sender, EventArgs e)
        {
            if (installed)
            {
                if (!noLaunch) Program.LaunchApp(installDir);
                this.Close();
                return;
            }
            installDir = txtDir.Text.Trim();
            if (installDir.Length == 0) { MessageBox.Show(this, "请填写安装目录。", "手机听筒"); return; }
            try
            {
                installDir = Path.GetFullPath(installDir);
            }
            catch { MessageBox.Show(this, "安装目录路径无效。", "手机听筒"); return; }
            txtDir.Enabled = false;
            btnBrowse.Enabled = false;
            btnMain.Enabled = false;
            try
            {
                Program.Install(installDir, true, true, delegate(int p, string s)
                {
                    bar.Value = Math.Max(0, Math.Min(100, p));
                    lblStatus.Text = s;
                    Application.DoEvents();
                });
            }
            catch (Exception ex)
            {
                MessageBox.Show(this, "安装失败：\r\n" + ex.Message, "手机听筒", MessageBoxButtons.OK, MessageBoxIcon.Error);
                txtDir.Enabled = true;
                btnBrowse.Enabled = true;
                btnMain.Enabled = true;
                return;
            }
            installed = true;
            btnMain.Enabled = true;
            btnMain.Text = "完成并启动";
            lblStatus.Text = "安装完成。点击「完成并启动」打开手机听筒。";
        }
    }
}
