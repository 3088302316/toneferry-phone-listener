// audiosink.exe —— 把 stdin 里的 PCM 实时播放到指定的 Windows 播放设备（winmm waveOut）
// 用于「手机麦克风」：Node 收到手机回传的 PCM 后写入本进程 stdin，输出到虚拟声卡（如 VB-Cable 的 CABLE Input）
// 编译：csc /nologo /target:exe /codepage:65001 /out:audiosink.exe audiosink.cs
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

static class AudioSink
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct WAVEFORMATEX
    {
        public ushort wFormatTag;
        public ushort nChannels;
        public uint nSamplesPerSec;
        public uint nAvgBytesPerSec;
        public ushort nBlockAlign;
        public ushort wBitsPerSample;
        public ushort cbSize;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct WAVEOUTCAPS
    {
        public ushort wMid;
        public ushort wPid;
        public uint vDriverVersion;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)]
        public string szPname;
        public uint dwFormats;
        public ushort wChannels;
        public ushort wReserved1;
        public uint dwSupport;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct WAVEHDR
    {
        public IntPtr lpData;
        public uint dwBufferLength;
        public uint dwBytesRecorded;
        public IntPtr dwUser;
        public uint dwFlags;
        public uint dwLoops;
        public IntPtr lpNext;
        public IntPtr reserved;
    }

    [DllImport("winmm.dll")] static extern uint waveOutGetNumDevs();
    [DllImport("winmm.dll", CharSet = CharSet.Unicode)] static extern uint waveOutGetDevCaps(IntPtr uDeviceID, out WAVEOUTCAPS caps, uint cbwoc);
    [DllImport("winmm.dll", CharSet = CharSet.Unicode)] static extern uint waveOutOpen(out IntPtr hwo, IntPtr uDeviceID, ref WAVEFORMATEX fmt, IntPtr dwCallback, IntPtr dwInstance, uint fdwOpen);
    [DllImport("winmm.dll")] static extern uint waveOutPrepareHeader(IntPtr hwo, IntPtr pwh, uint cbwh);
    [DllImport("winmm.dll")] static extern uint waveOutWrite(IntPtr hwo, IntPtr pwh, uint cbwh);
    [DllImport("winmm.dll")] static extern uint waveOutUnprepareHeader(IntPtr hwo, IntPtr pwh, uint cbwh);
    [DllImport("winmm.dll")] static extern uint waveOutReset(IntPtr hwo);
    [DllImport("winmm.dll")] static extern uint waveOutClose(IntPtr hwo);

    const uint WAVE_MAPPER = 0xFFFFFFFF;
    const uint WHDR_DONE = 0x00000001;
    const uint WHDR_INQUEUE = 0x00000010;

    static int ReadFull(Stream s, byte[] buf, int count)
    {
        int off = 0;
        while (off < count)
        {
            int n = s.Read(buf, off, count - off);
            if (n <= 0) break;
            off += n;
        }
        return off;
    }

    static int Main(string[] args)
    {
        try { Console.OutputEncoding = System.Text.Encoding.UTF8; } catch (Exception) { }
        int rate = 48000, channels = 1, bits = 16, chunkMs = 20, nbuf = 8;
        string device = null;
        int devIndex = -1;
        for (int i = 0; i < args.Length; i++)
        {
            string a = args[i];
            if (a == "--device" && i + 1 < args.Length) device = args[++i];
            else if (a == "--device-index" && i + 1 < args.Length) int.TryParse(args[++i], out devIndex);
            else if (a == "--rate" && i + 1 < args.Length) int.TryParse(args[++i], out rate);
            else if (a == "--channels" && i + 1 < args.Length) int.TryParse(args[++i], out channels);
            else if (a == "--bits" && i + 1 < args.Length) int.TryParse(args[++i], out bits);
            else if (a == "--chunk-ms" && i + 1 < args.Length) int.TryParse(args[++i], out chunkMs);
        }

        int num = (int)waveOutGetNumDevs();
        var names = new List<string>();
        int chosen = -1;
        for (int i = 0; i < num; i++)
        {
            WAVEOUTCAPS caps;
            uint r = waveOutGetDevCaps((IntPtr)i, out caps, (uint)Marshal.SizeOf(typeof(WAVEOUTCAPS)));
            string nm = (r == 0 && caps.szPname != null) ? caps.szPname : "";
            names.Add(nm);
            if (device != null && nm.IndexOf(device, StringComparison.OrdinalIgnoreCase) >= 0) chosen = i;
        }
        if (devIndex >= 0) chosen = devIndex;

        if (chosen < 0 && device != null)
        {
            Console.Error.WriteLine("DEVICE_NOT_FOUND|" + string.Join("|", names.ToArray()));
            return 2;
        }

        WAVEFORMATEX fmt = new WAVEFORMATEX();
        fmt.wFormatTag = 1; // PCM
        fmt.nChannels = (ushort)channels;
        fmt.nSamplesPerSec = (uint)rate;
        fmt.wBitsPerSample = (ushort)bits;
        fmt.nBlockAlign = (ushort)(channels * bits / 8);
        fmt.nAvgBytesPerSec = (uint)(rate * fmt.nBlockAlign);
        fmt.cbSize = 0;

        IntPtr hwo;
        IntPtr devPtr = chosen >= 0 ? new IntPtr(chosen) : new IntPtr(unchecked((int)WAVE_MAPPER));
        uint hr = waveOutOpen(out hwo, devPtr, ref fmt, IntPtr.Zero, IntPtr.Zero, 0);
        if (hr != 0)
        {
            Console.Error.WriteLine("OPEN_FAILED|" + hr);
            return 3;
        }

        string chosenName = (chosen >= 0 && chosen < names.Count) ? names[chosen] : "(默认播放设备)";
        Console.Out.WriteLine("READY|" + chosenName + "|" + rate + "|" + channels + "|" + bits);
        Console.Out.Flush();

        int blockAlign = channels * bits / 8;
        int bufBytes = rate * blockAlign * chunkMs / 1000;
        if (bufBytes < 512) bufBytes = 512;
        int hdrSize = Marshal.SizeOf(typeof(WAVEHDR));

        IntPtr[] hdrs = new IntPtr[nbuf];
        IntPtr[] datas = new IntPtr[nbuf];
        for (int i = 0; i < nbuf; i++)
        {
            hdrs[i] = Marshal.AllocHGlobal(hdrSize);
            datas[i] = Marshal.AllocHGlobal(bufBytes);
            WAVEHDR h = new WAVEHDR();
            h.lpData = datas[i];
            h.dwBufferLength = (uint)bufBytes;
            h.dwFlags = 0;
            Marshal.StructureToPtr(h, hdrs[i], false);
            waveOutPrepareHeader(hwo, hdrs[i], (uint)hdrSize);
        }

        byte[] data = new byte[bufBytes];
        Stream stdin = Console.OpenStandardInput();
        int cur = 0;
        int totalBytes = 0;
        while (true)
        {
            int got = ReadFull(stdin, data, bufBytes);
            if (got <= 0) break;

            // 等这个槽位播完再用（最多 8×20ms 在队列里，延迟有上限）
            for (int guard = 0; guard < 5000; guard++)
            {
                WAVEHDR h = (WAVEHDR)Marshal.PtrToStructure(hdrs[cur], typeof(WAVEHDR));
                if ((h.dwFlags & WHDR_INQUEUE) == 0) break;
                Thread.Sleep(1);
            }

            Marshal.Copy(data, 0, datas[cur], got);
            WAVEHDR hw = (WAVEHDR)Marshal.PtrToStructure(hdrs[cur], typeof(WAVEHDR));
            hw.dwBufferLength = (uint)got;
            hw.dwFlags = 0x00000002; // WHDR_PREPARED（不能清零，否则 waveOutWrite 返回 WAVERR_UNPREPARED）
            Marshal.StructureToPtr(hw, hdrs[cur], false);
            uint wres = waveOutWrite(hwo, hdrs[cur], (uint)hdrSize);
            if (wres != 0 && totalBytes == 0) { Console.Error.WriteLine("WRITE_FAILED|" + wres); return 4; }
            totalBytes += got;
            cur = (cur + 1) % nbuf;
        }

        // 等排队的缓冲播完
        Thread.Sleep(300);
        waveOutReset(hwo);
        for (int i = 0; i < nbuf; i++)
        {
            waveOutUnprepareHeader(hwo, hdrs[i], (uint)hdrSize);
            Marshal.FreeHGlobal(hdrs[i]);
            Marshal.FreeHGlobal(datas[i]);
        }
        waveOutClose(hwo);
        return 0;
    }
}
