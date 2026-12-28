param([uint32]$BlockPid = 0, [string]$ProfilesPath = "")
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try {
  [Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
  [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
} catch {}
$source = @'
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;

public static class XiaoyiDictationInjector
{
    [StructLayout(LayoutKind.Sequential)]
    public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Sequential)]
    public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Explicit)]
    public struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
    [StructLayout(LayoutKind.Sequential)]
    public struct INPUT { public uint type; public INPUTUNION u; }

    [DllImport("user32.dll", SetLastError = true)]
    static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextLength(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vKey);
    [DllImport("user32.dll")] static extern uint MapVirtualKey(uint uCode, uint uMapType);
    [DllImport("kernel32.dll")] static extern uint GetCurrentProcessId();
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] public struct GUITHREADINFO { public uint cbSize; public uint flags; public IntPtr hwndActive; public IntPtr hwndFocus; public IntPtr hwndCapture; public IntPtr hwndMenuOwner; public IntPtr hwndMoveSize; public IntPtr hwndCaret; public RECT rcCaret; }
    [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint idThread, ref GUITHREADINFO lpgui);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr hWnd);
    [DllImport("user32.dll", SetLastError = true)] static extern bool OpenClipboard(IntPtr hWndNewOwner);
    [DllImport("user32.dll")] static extern bool CloseClipboard();
    [DllImport("user32.dll")] static extern bool EmptyClipboard();
    [DllImport("user32.dll", SetLastError = true)] static extern IntPtr GetClipboardData(uint uFormat);
    [DllImport("user32.dll", SetLastError = true)] static extern IntPtr SetClipboardData(uint uFormat, IntPtr hMem);
    [DllImport("user32.dll")] static extern uint EnumClipboardFormats(uint format);
    [DllImport("user32.dll")] static extern uint GetClipboardSequenceNumber();
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr GlobalAlloc(uint uFlags, UIntPtr dwBytes);
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr GlobalLock(IntPtr hMem);
    [DllImport("kernel32.dll")] static extern bool GlobalUnlock(IntPtr hMem);
    [DllImport("kernel32.dll")] static extern UIntPtr GlobalSize(IntPtr hMem);
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr GlobalFree(IntPtr hMem);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern uint RegisterClipboardFormat(string lpszFormat);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern int GetClipboardFormatName(uint format, StringBuilder lpszFormatName, int cchMaxCount);

    class ClipItem { public uint Format; public byte[] Data; }

    public static IntPtr GetNativeFocusHwnd(uint threadId)
    {
        try { GUITHREADINFO g = new GUITHREADINFO(); g.cbSize = (uint)Marshal.SizeOf(typeof(GUITHREADINFO)); if (!GetGUIThreadInfo(threadId, ref g)) return IntPtr.Zero; return g.hwndFocus; } catch { return IntPtr.Zero; }
    }
    public static string WindowClass(IntPtr hwnd)
    {
        try { StringBuilder sb = new StringBuilder(256); if (GetClassName(hwnd, sb, sb.Capacity) <= 0) return ""; return sb.ToString(); } catch { return ""; }
    }
    public static bool NativeWindowVisible(IntPtr hwnd) { try { return IsWindowVisible(hwnd); } catch { return false; } }
    public static bool NativeWindowEnabled(IntPtr hwnd) { try { return IsWindowEnabled(hwnd); } catch { return false; } }

    // Only copy well-known HGLOBAL clipboard formats. Never call GlobalSize/Lock
    // on GDI handles (CF_BITMAP/CF_PALETTE/CF_ENHMETAFILE) or OLE private objects:
    // doing so can corrupt the PowerShell heap (0xc0000374) and kill the injector.
    static bool IsSafeClipboardFormat(uint format, string name)
    {
        switch (format)
        {
            case 1:   // CF_TEXT
            case 7:   // CF_OEMTEXT
            case 8:   // CF_DIB
            case 13:  // CF_UNICODETEXT
            case 15:  // CF_HDROP
            case 16:  // CF_LOCALE
            case 17:  // CF_DIBV5
                return true;
        }
        if (format < 0xC000) return false;
        string n = (name ?? "").ToLowerInvariant();
        return n == "html format" || n == "png" || n == "image/png" ||
               n == "jfif" || n == "image/jpeg" || n == "gif" || n == "image/gif" ||
               n == "rich text format" || n == "rtf" ||
               n == "filenamew" || n == "filename" ||
               n == "uniformresourcelocatorw" || n == "uniformresourcelocator" ||
               n == "sourceurl" || n == "text/html" || n == "text/plain" || n == "text/uri-list";
    }

    // Snapshot safe clipboard formats as raw HGLOBAL bytes. Unknown/OLE/GDI
    // formats are skipped rather than passed to GlobalSize (the crash source).
    static bool SnapshotClipboard(out List<ClipItem> items)
    {
        items = new List<ClipItem>();
        if (!OpenClipboard(IntPtr.Zero)) return false;
        try
        {
            uint f = 0;
            while ((f = EnumClipboardFormats(f)) != 0)
            {
                string fmtName = "";
                if (f >= 0xC000)
                {
                    StringBuilder nb = new StringBuilder(256);
                    int nlen = GetClipboardFormatName(f, nb, nb.Capacity);
                    if (nlen > 0) fmtName = nb.ToString();
                }
                if (!IsSafeClipboardFormat(f, fmtName)) continue;
                IntPtr h = GetClipboardData(f);
                if (h == IntPtr.Zero) continue;
                UIntPtr szp = GlobalSize(h);
                ulong sz = szp.ToUInt64();
                if (sz == 0 || sz > (ulong)(64 * 1024 * 1024)) continue;
                IntPtr ptr = GlobalLock(h);
                if (ptr == IntPtr.Zero) continue;
                byte[] data = new byte[(int)sz];
                try { Marshal.Copy(ptr, data, 0, data.Length); } finally { GlobalUnlock(h); }
                ClipItem it = new ClipItem(); it.Format = f; it.Data = data;
                items.Add(it);
            }
            return true;
        }
        catch { return false; }
        finally { CloseClipboard(); }
    }

    static bool RestoreClipboard(List<ClipItem> items)
    {
        if (!OpenClipboard(IntPtr.Zero)) return false;
        try
        {
            if (!EmptyClipboard()) return false;
            foreach (ClipItem it in items)
            {
                if (it.Data == null || it.Data.Length == 0) continue;
                IntPtr h = GlobalAlloc(0x0002, (UIntPtr)it.Data.Length);
                if (h == IntPtr.Zero) return false;
                IntPtr ptr = GlobalLock(h);
                if (ptr == IntPtr.Zero) { GlobalFree(h); return false; }
                try { Marshal.Copy(it.Data, 0, ptr, it.Data.Length); } finally { GlobalUnlock(h); }
                if (SetClipboardData(it.Format, h) == IntPtr.Zero) { GlobalFree(h); return false; }
            }
            return true;
        }
        catch { return false; }
        finally { CloseClipboard(); }
    }

    static bool SetClipboardUnicode(string text)
    {
        if (!OpenClipboard(IntPtr.Zero)) return false;
        try
        {
            if (!EmptyClipboard()) return false;
            byte[] data = Encoding.Unicode.GetBytes(text + "\0");
            IntPtr h = GlobalAlloc(0x0002, (UIntPtr)data.Length);
            if (h == IntPtr.Zero) return false;
            IntPtr ptr = GlobalLock(h);
            if (ptr == IntPtr.Zero) { GlobalFree(h); return false; }
            try { Marshal.Copy(data, 0, ptr, data.Length); } finally { GlobalUnlock(h); }
            if (SetClipboardData(13, h) == IntPtr.Zero) { GlobalFree(h); return false; }
            return true;
        }
        catch { return false; }
        finally { CloseClipboard(); }
    }

    static string ReadClipboardUnicode()
    {
        if (!OpenClipboard(IntPtr.Zero)) return null;
        try
        {
            IntPtr h = GetClipboardData(13);
            if (h == IntPtr.Zero) return null;
            IntPtr ptr = GlobalLock(h);
            if (ptr == IntPtr.Zero) return null;
            try { return Marshal.PtrToStringUni(ptr); } finally { GlobalUnlock(h); }
        }
        catch { return null; }
        finally { CloseClipboard(); }
    }

    static bool SendCtrlCombo(ushort vk)
    {
        ushort cs = (ushort)(MapVirtualKey(0x11, 0) & 0xffff);
        ushort vs = (ushort)(MapVirtualKey(vk, 0) & 0xffff);
        INPUT[] a = new INPUT[4];
        a[0] = Key(0x11, cs, 0); a[1] = Key(vk, vs, 0); a[2] = Key(vk, vs, 2); a[3] = Key(0x11, cs, 2);
        return SendInput(4, a, Marshal.SizeOf(typeof(INPUT))) == 4;
    }

    static bool StillSameWindowFocus(long expectedHwnd)
    {
        try
        {
            IntPtr hwnd = GetForegroundWindow();
            if (hwnd.ToInt64() != expectedHwnd || !IsWindowVisible(hwnd) || !IsWindowEnabled(hwnd)) return false;
            uint pid;
            uint tid = GetWindowThreadProcessId(hwnd, out pid);
            if (tid == 0) return false;
            return GetNativeFocusHwnd(tid).ToInt64() == expectedHwnd;
        }
        catch { return false; }
    }

    static bool SendRightArrow()
    {
        ushort sc = (ushort)(MapVirtualKey(0x27, 0) & 0xffff);
        INPUT[] a = new INPUT[2];
        a[0] = Key(0x27, sc, 0); a[1] = Key(0x27, sc, 2);
        return SendInput(2, a, Marshal.SizeOf(typeof(INPUT))) == 2;
    }

    // WeChat-only (already gated by PowerShell to Weixin.exe/Qt top window).
    // Save the clipboard, paste CF_UNICODETEXT, verify with Ctrl+A/C, collapse the
    // selection with Right (leave text in box), and restore the exact clipboard in
    // all paths. Never sends Enter.
    public static string PasteExactWeixin(string text, long expectedHwnd)
    {
        if (GetForegroundWindow().ToInt64() != expectedHwnd) return "ERR\tFOREGROUND_CHANGED\t0";
        if (IsDown(0x10) || IsDown(0x11) || IsDown(0x12) || IsDown(0x5B) || IsDown(0x5C)) return "ERR\tMODIFIER_DOWN\t0";
        List<ClipItem> backup;
        if (!SnapshotClipboard(out backup)) return "ERR\tINJECT_FAILED\t0";
        string outcome = "ERR\tINJECT_FAILED\t0";
        bool didVerify = false;
        bool pasteAttempted = false;
        try
        {
            if (SetClipboardUnicode(text) && SendCtrlCombo(0x56))
            {
                pasteAttempted = true;
                if (StillSameWindowFocus(expectedHwnd))
                {
                System.Threading.Thread.Sleep(300);
                string sentinel = "XiaoyiClipboardSentinel-" + Guid.NewGuid().ToString("N");
                if (StillSameWindowFocus(expectedHwnd) && SetClipboardUnicode(sentinel))
                {
                    string checkSentinel = ReadClipboardUnicode();
                    if (checkSentinel == sentinel && checkSentinel != text)
                    {
                        uint seqSentinel = GetClipboardSequenceNumber();
                        if (StillSameWindowFocus(expectedHwnd) && SendCtrlCombo(0x41))
                        {
                            System.Threading.Thread.Sleep(80);
                            if (SendCtrlCombo(0x43))
                            {
                                for (int i = 0; i < 30; i++)
                                {
                                    if (GetClipboardSequenceNumber() != seqSentinel && ReadClipboardUnicode() == text) { didVerify = true; break; }
                                    System.Threading.Thread.Sleep(50);
                                }
                            }
                            SendRightArrow();
                            System.Threading.Thread.Sleep(80);
                        }
                    }
                }
                }
            }
            if (didVerify && StillSameWindowFocus(expectedHwnd))
            {
                int nl = 0;
                for (int i = 0; i < text.Length; i++)
                {
                    char c = text[i];
                    if (c == '\r') { nl++; if (i + 1 < text.Length && text[i + 1] == '\n') i++; }
                    else if (c == '\n') nl++;
                }
                outcome = "OK\t" + text.Length + "\t" + nl;
            }
            else if (pasteAttempted)
            {
                outcome = "ERR\tINJECT_FAILED\t" + text.Length;
            }
        }
        catch { outcome = pasteAttempted ? "ERR\tINJECT_FAILED\t" + text.Length : "ERR\tINJECT_FAILED\t0"; }
        bool restored = RestoreClipboard(backup);
        if (!restored) outcome = "ERR\tINJECT_FAILED\t" + (pasteAttempted ? text.Length : 0);
        return outcome;
    }
    static bool SetClipboardImage(byte[] dib, byte[] png)
    {
        uint pngfmt = RegisterClipboardFormat("PNG");
        if (!OpenClipboard(IntPtr.Zero)) return false;
        try
        {
            if (!EmptyClipboard()) return false;
            IntPtr h = GlobalAlloc(0x0002, (UIntPtr)dib.Length);
            if (h == IntPtr.Zero) return false;
            IntPtr ptr = GlobalLock(h);
            if (ptr == IntPtr.Zero) { GlobalFree(h); return false; }
            try { Marshal.Copy(dib, 0, ptr, dib.Length); } finally { GlobalUnlock(h); }
            if (SetClipboardData(8, h) == IntPtr.Zero) { GlobalFree(h); return false; }
            if (png != null && png.Length > 0 && pngfmt != 0)
            {
                IntPtr hp = GlobalAlloc(0x0002, (UIntPtr)png.Length);
                if (hp == IntPtr.Zero) return false;
                IntPtr pp = GlobalLock(hp);
                if (pp == IntPtr.Zero) { GlobalFree(hp); return false; }
                try { Marshal.Copy(png, 0, pp, png.Length); } finally { GlobalUnlock(hp); }
                if (SetClipboardData(pngfmt, hp) == IntPtr.Zero) { GlobalFree(hp); return false; }
            }
            return true;
        }
        catch { return false; }
        finally { CloseClipboard(); }
    }

    // Doubao photo attachment: fully snapshot clipboard (HGLOBAL + GDI handles via
    // OleDuplicateData), put CF_DIB + registered PNG, Ctrl+V, wait, then ALWAYS
    // restore the original clipboard. No Enter here; the caller must verify the
    // new UIA Image node first.
    public static string PasteImageDoubao(string imagePath, long expectedHwnd)
    {
        if (GetForegroundWindow().ToInt64() != expectedHwnd) return "ERR\tFOREGROUND_CHANGED\t0";
        if (IsDown(0x10) || IsDown(0x11) || IsDown(0x12) || IsDown(0x5B) || IsDown(0x5C)) return "ERR\tMODIFIER_DOWN\t0";
        List<ClipItem> backup;
        if (!SnapshotClipboard(out backup)) return "ERR\tINJECT_FAILED\t0";
        string outcome = "ERR\tINJECT_FAILED\t0";
        bool pasted = false;
        try
        {
            byte[] dib = null;
            byte[] png = null;
            using (Image img = Image.FromFile(imagePath))
            {
                using (MemoryStream ms = new MemoryStream())
                {
                    img.Save(ms, ImageFormat.Bmp);
                    byte[] all = ms.ToArray();
                    if (all.Length > 14) { dib = new byte[all.Length - 14]; Buffer.BlockCopy(all, 14, dib, 0, dib.Length); }
                }
                using (MemoryStream ms2 = new MemoryStream())
                {
                    img.Save(ms2, ImageFormat.Png);
                    png = ms2.ToArray();
                }
            }
            if (dib != null && png != null && SetClipboardImage(dib, png) && SendCtrlCombo(0x56))
            {
                pasted = true;
                System.Threading.Thread.Sleep(1000);
            }
            if (pasted && GetForegroundWindow().ToInt64() == expectedHwnd) outcome = "OK\t0\t0";
        }
        catch { outcome = "ERR\tINJECT_FAILED\t0"; }
        bool restored = RestoreClipboard(backup);
        if (!restored) outcome = "ERR\tINJECT_FAILED\t0";
        return outcome;
    }

    static bool SetClipboardFile(string filePath)
    {
        byte[] pathBytes = Encoding.Unicode.GetBytes(filePath + "\0");
        byte[] data = new byte[20 + pathBytes.Length + 2];
        Buffer.BlockCopy(BitConverter.GetBytes((uint)20), 0, data, 0, 4);
        Buffer.BlockCopy(BitConverter.GetBytes((uint)1), 0, data, 16, 4); // fWide
        Buffer.BlockCopy(pathBytes, 0, data, 20, pathBytes.Length);
        if (!OpenClipboard(IntPtr.Zero)) return false;
        try
        {
            if (!EmptyClipboard()) return false;
            IntPtr h = GlobalAlloc(0x0042, (UIntPtr)data.Length);
            if (h == IntPtr.Zero) return false;
            IntPtr ptr = GlobalLock(h);
            if (ptr == IntPtr.Zero) { GlobalFree(h); return false; }
            try { Marshal.Copy(data, 0, ptr, data.Length); } finally { GlobalUnlock(h); }
            if (SetClipboardData(15, h) == IntPtr.Zero) { GlobalFree(h); return false; }
            return true;
        }
        catch { return false; }
        finally { CloseClipboard(); }
    }

    // Doubao file attachment: full clipboard snapshot first (CF_HDROP is an
    // HGLOBAL DROPFILES blob; GDI formats use OleDuplicateData), put CF_HDROP
    // for the absolute temp path, Ctrl+V, wait, restore clipboard ALWAYS.
    // No Enter here; caller must verify the new UIA file card first.
    public static string PasteFileDoubao(string filePath, long expectedHwnd)
    {
        if (GetForegroundWindow().ToInt64() != expectedHwnd) return "ERR\tFOREGROUND_CHANGED\t0";
        if (IsDown(0x10) || IsDown(0x11) || IsDown(0x12) || IsDown(0x5B) || IsDown(0x5C)) return "ERR\tMODIFIER_DOWN\t0";
        if (!File.Exists(filePath)) return "ERR\tINJECT_FAILED\t0";
        List<ClipItem> backup;
        if (!SnapshotClipboard(out backup)) return "ERR\tINJECT_FAILED\t0";
        string outcome = "ERR\tINJECT_FAILED\t0";
        bool pasted = false;
        try
        {
            if (SetClipboardFile(filePath) && SendCtrlCombo(0x56))
            {
                pasted = true;
                System.Threading.Thread.Sleep(1000);
            }
            if (pasted && GetForegroundWindow().ToInt64() == expectedHwnd) outcome = "OK\t0\t0";
        }
        catch { outcome = "ERR\tINJECT_FAILED\t0"; }
        bool restored = RestoreClipboard(backup);
        if (!restored) outcome = "ERR\tINJECT_FAILED\t0";
        return outcome;
    }

    static INPUT Key(ushort vk, ushort scan, uint flags)
    {
        INPUT i = new INPUT();
        i.type = 1; // INPUT_KEYBOARD
        i.u.ki.wVk = vk;
        i.u.ki.wScan = scan;
        i.u.ki.dwFlags = flags;
        i.u.ki.time = 0;
        i.u.ki.dwExtraInfo = IntPtr.Zero;
        return i;
    }
    static void AddUnicode(List<INPUT> list, ushort codeUnit)
    {
        list.Add(Key(0, codeUnit, 0x0004)); // KEYEVENTF_UNICODE
        list.Add(Key(0, codeUnit, 0x0006)); // KEYEVENTF_UNICODE | KEYEVENTF_KEYUP
    }
    static void AddVirtual(List<INPUT> list, ushort vk)
    {
        ushort scan = (ushort)(MapVirtualKey(vk, 0) & 0xffff);
        list.Add(Key(vk, scan, 0));
        list.Add(Key(vk, scan, 0x0002)); // KEYEVENTF_KEYUP
    }
    static bool IsDown(int vk) { return (GetAsyncKeyState(vk) & 0x8000) != 0; }
    public static string Send(string text, long expectedHwnd)
    {
        IntPtr hwnd = GetForegroundWindow();
        if (hwnd == IntPtr.Zero) return "ERR\tNO_FOREGROUND\t0";
        if (expectedHwnd != 0 && hwnd.ToInt64() != expectedHwnd) return "ERR\tFOREGROUND_CHANGED\t0";
        uint pid;
        GetWindowThreadProcessId(hwnd, out pid);
        if (pid == GetCurrentProcessId()) return "ERR\tSELF_FOREGROUND\t0";
        // Modifier keys could turn text into shortcuts/IME toggles. Refuse
        // rather than guessing/clearing the user's keyboard state.
        if (IsDown(0x10) || IsDown(0x11) || IsDown(0x12) || IsDown(0x5B) || IsDown(0x5C)) return "ERR\tMODIFIER_DOWN\t0";

        List<INPUT> batch = new List<INPUT>();
        int sentChars = 0;
        int pendingUnits = 0;
        int newlines = 0;
        try
        {
            for (int i = 0; i < text.Length; i++)
            {
                char ch = text[i];
                if (ch == '\r')
                {
                    if (i + 1 < text.Length && text[i + 1] == '\n') i++;
                    AddVirtual(batch, 0x0D); newlines++;
                }
                else if (ch == '\n') { AddVirtual(batch, 0x0D); newlines++; }
                else if (ch == '\t') { AddVirtual(batch, 0x09); }
                else { AddUnicode(batch, (ushort)ch); }
                pendingUnits++;
                if (batch.Count >= 480 || i == text.Length - 1)
                {
                    if (GetForegroundWindow() != hwnd) return "ERR\tFOREGROUND_CHANGED\t" + sentChars;
                    INPUT[] arr = batch.ToArray();
                    uint inserted = SendInput((uint)arr.Length, arr, Marshal.SizeOf(typeof(INPUT)));
                    if (inserted == 0)
                    {
                        int winerr = Marshal.GetLastWin32Error();
                        string code = (winerr == 5) ? "UIPI_DENIED" : "INJECT_FAILED";
                        return "ERR\t" + code + "\t" + sentChars + "\t" + winerr;
                    }
                    if (inserted != (uint)arr.Length) return "ERR\tINJECT_FAILED\t" + sentChars + "\tpartial";
                    sentChars += pendingUnits; pendingUnits = 0;
                    batch.Clear();
                }
            }
            return "OK\t" + text.Length + "\t" + newlines;
        }
        catch (Exception ex)
        {
            return "ERR\tINJECT_FAILED\t" + sentChars + "\t" + ex.GetType().Name;
        }
    }

    // Live dictation must never synthesize Enter/Tab or other control keys:
    // those can submit a search box or move focus away from the locked field.
    public static string NormalizeSyncText(string text)
    {
        if (string.IsNullOrEmpty(text)) return "";
        StringBuilder sb = new StringBuilder(text.Length);
        for (int i = 0; i < text.Length; i++)
        {
            char ch = text[i];
            if (ch == '\r')
            {
                if (i + 1 < text.Length && text[i + 1] == '\n') i++;
                sb.Append(' ');
            }
            else if (ch == '\n' || ch == '\t' || ch < 0x20)
            {
                sb.Append(' ');
            }
            else
            {
                sb.Append(ch);
            }
        }
        return sb.ToString();
    }

    static string[] SplitTextElements(string text)
    {
        text = text ?? "";
        int[] starts = StringInfo.ParseCombiningCharacters(text);
        string[] elems = new string[starts.Length];
        for (int i = 0; i < starts.Length; i++)
        {
            int start = starts[i];
            int end = (i + 1 < starts.Length) ? starts[i + 1] : text.Length;
            elems[i] = text.Substring(start, end - start);
        }
        return elems;
    }

    static string DeleteBackwards(int count, long expectedHwnd)
    {
        IntPtr hwnd = GetForegroundWindow();
        if (hwnd == IntPtr.Zero) return "ERR\tNO_FOREGROUND\t0";
        if (expectedHwnd != 0 && hwnd.ToInt64() != expectedHwnd) return "ERR\tFOREGROUND_CHANGED\t0";
        uint pid;
        GetWindowThreadProcessId(hwnd, out pid);
        if (pid == GetCurrentProcessId()) return "ERR\tSELF_FOREGROUND\t0";
        if (IsDown(0x10) || IsDown(0x11) || IsDown(0x12) || IsDown(0x5B) || IsDown(0x5C)) return "ERR\tMODIFIER_DOWN\t0";
        if (count <= 0) return "OK\t0\t0";
        ushort vk = 0x08;
        ushort scan = (ushort)(MapVirtualKey(vk, 0) & 0xffff);
        int deleted = 0;
        try
        {
            while (deleted < count)
            {
                if (GetForegroundWindow() != hwnd) return "ERR\tFOREGROUND_CHANGED\t" + deleted;
                // One key at a time. Batching backspaces makes RichEdit/Notepad
                // reorder them with following Unicode input and corrupt the text.
                INPUT[] arr = new INPUT[] { Key(vk, scan, 0), Key(vk, scan, 0x0002) };
                uint sent = SendInput((uint)arr.Length, arr, Marshal.SizeOf(typeof(INPUT)));
                if (sent != (uint)arr.Length) return "ERR\tINJECT_FAILED\t" + deleted;
                deleted++;
                System.Threading.Thread.Sleep(8);
            }
            return "OK\t" + deleted + "\t0";
        }
        catch (Exception ex)
        {
            return "ERR\tINJECT_FAILED\t" + deleted + "\t" + ex.GetType().Name;
        }
    }

    // ApplySyncText uses Unicode-only pacing (never Enter/Tab). A short pause
    // after each code point keeps Notepad/WPS/Chromium input queues in order.
    static string SendSyncText(string text, long expectedHwnd)
    {
        IntPtr hwnd = GetForegroundWindow();
        if (hwnd == IntPtr.Zero) return "ERR\tNO_FOREGROUND\t0";
        if (expectedHwnd != 0 && hwnd.ToInt64() != expectedHwnd) return "ERR\tFOREGROUND_CHANGED\t0";
        uint pid;
        GetWindowThreadProcessId(hwnd, out pid);
        if (pid == GetCurrentProcessId()) return "ERR\tSELF_FOREGROUND\t0";
        if (IsDown(0x10) || IsDown(0x11) || IsDown(0x12) || IsDown(0x5B) || IsDown(0x5C)) return "ERR\tMODIFIER_DOWN\t0";

        int sentChars = 0;
        try
        {
            for (int i = 0; i < text.Length; i++)
            {
                if (GetForegroundWindow() != hwnd) return "ERR\tFOREGROUND_CHANGED\t" + sentChars;
                char ch = text[i];
                if (char.IsHighSurrogate(ch) && i + 1 < text.Length && char.IsLowSurrogate(text[i + 1]))
                {
                    INPUT[] pair = new INPUT[] {
                        Key(0, (ushort)ch, 0x0004), Key(0, (ushort)ch, 0x0006),
                        Key(0, (ushort)text[i + 1], 0x0004), Key(0, (ushort)text[i + 1], 0x0006)
                    };
                    uint sentPair = SendInput((uint)pair.Length, pair, Marshal.SizeOf(typeof(INPUT)));
                    if (sentPair != (uint)pair.Length) return "ERR\tINJECT_FAILED\t" + sentChars;
                    i++;
                    sentChars++;
                }
                else
                {
                    INPUT[] one = new INPUT[] { Key(0, (ushort)ch, 0x0004), Key(0, (ushort)ch, 0x0006) };
                    uint sent = SendInput((uint)one.Length, one, Marshal.SizeOf(typeof(INPUT)));
                    if (sent != (uint)one.Length) return "ERR\tINJECT_FAILED\t" + sentChars;
                    sentChars++;
                }
                System.Threading.Thread.Sleep(5);
            }
            return "OK\t" + sentChars + "\t0";
        }
        catch (Exception ex)
        {
            return "ERR\tINJECT_FAILED\t" + sentChars + "\t" + ex.GetType().Name;
        }
    }

    // Live dictation: only replace the changed suffix after the common prefix.
    // The phone sends the complete current transcript on every update; this
    // keeps the computer field identical while avoiding retyping the whole text.
    public static string ApplySyncText(string previous, string next, long expectedHwnd)
    {
        IntPtr hwnd = GetForegroundWindow();
        if (hwnd == IntPtr.Zero) return "ERR\tNO_FOREGROUND\t0";
        if (expectedHwnd != 0 && hwnd.ToInt64() != expectedHwnd) return "ERR\tFOREGROUND_CHANGED\t0";
        uint pid;
        GetWindowThreadProcessId(hwnd, out pid);
        if (pid == GetCurrentProcessId()) return "ERR\tSELF_FOREGROUND\t0";
        if (IsDown(0x10) || IsDown(0x11) || IsDown(0x12) || IsDown(0x5B) || IsDown(0x5C)) return "ERR\tMODIFIER_DOWN\t0";

        previous = NormalizeSyncText(previous ?? "");
        next = NormalizeSyncText(next ?? "");
        string[] oldElems = SplitTextElements(previous);
        string[] newElems = SplitTextElements(next);
        int common = 0;
        while (common < oldElems.Length && common < newElems.Length && oldElems[common] == newElems[common]) common++;
        int deleteCount = oldElems.Length - common;
        if (deleteCount > 0)
        {
            string del = DeleteBackwards(deleteCount, expectedHwnd);
            if (!del.StartsWith("OK\t")) return del;
            System.Threading.Thread.Sleep(60);
        }
        StringBuilder suffix = new StringBuilder();
        for (int i = common; i < newElems.Length; i++) suffix.Append(newElems[i]);
        if (suffix.Length > 0)
        {
            string sent = SendSyncText(suffix.ToString(), expectedHwnd);
            if (!sent.StartsWith("OK\t")) return sent;
            System.Threading.Thread.Sleep(20);
        }
        return "OK\t" + next.Length + "\t" + deleteCount;
    }

    // Read-only window text for exact, configured chat-window classification.
    public static string WindowTitle(IntPtr hwnd)
    {
        try
        {
            int n = GetWindowTextLength(hwnd);
            if (n <= 0) return "";
            StringBuilder sb = new StringBuilder(n + 1);
            GetWindowText(hwnd, sb, sb.Capacity);
            return sb.ToString();
        }
        catch { return ""; }
    }

    // Explicit auto-submit path: exactly one VK_RETURN, only after the caller
    // has matched an exact chat-window rule and verified editable focus.
    public static string SubmitReturn(long expectedHwnd)
    {
        IntPtr hwnd = GetForegroundWindow();
        if (hwnd.ToInt64() != expectedHwnd) return "ERR\tFOREGROUND_CHANGED";
        if (IsDown(0x10) || IsDown(0x11) || IsDown(0x12) || IsDown(0x5B) || IsDown(0x5C)) return "ERR\tMODIFIER_DOWN";
        ushort vk = 0x0D;
        ushort scan = (ushort)(MapVirtualKey(vk, 0) & 0xffff);
        INPUT[] arr = new INPUT[2];
        arr[0] = Key(vk, scan, 0);
        arr[1] = Key(vk, scan, 0x0002);
        uint inserted = SendInput(2, arr, Marshal.SizeOf(typeof(INPUT)));
        if (inserted != 2) return "ERR\tSUBMIT_SENDINPUT_FAILED";
        return "OK";
    }
}
'@
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition $source -Language CSharp -ReferencedAssemblies System.Drawing
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

function Get-FocusSnapshot {
  try {
    $fe = [System.Windows.Automation.AutomationElement]::FocusedElement
    if ($null -eq $fe) { return $null }
    $cur = $fe.Current
    $rid = ""
    try { $rid = ($fe.GetRuntimeId() -join ".") } catch {}
    if ([string]::IsNullOrEmpty($rid)) { return $null }
    return @{
      Element = $fe
      RuntimeId = $rid
      ProcessId = [int]$cur.ProcessId
      NativeWindowHandle = [long]$cur.NativeWindowHandle
      ControlType = $cur.ControlType.ProgrammaticName
      Enabled = [bool]$cur.IsEnabled
      Focusable = [bool]$cur.IsKeyboardFocusable
      Offscreen = [bool]$cur.IsOffscreen
    }
  } catch { return $null }
}

function Test-EditableElement($fe) {
  if ($null -eq $fe) { return $false }
  try {
    $cur = $fe.Current
    if (-not ($cur.IsEnabled -and $cur.IsKeyboardFocusable -and (-not $cur.IsOffscreen))) { return $false }
    $vp = $null
    try { $vp = $fe.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern) } catch { $vp = $null }
    if ($null -ne $vp) {
      if (-not $vp.Current.IsReadOnly) { return $true }
    } elseif ($cur.ControlType.ProgrammaticName -eq "ControlType.Edit") {
      return $true
    }
    try {
      $tp = $fe.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern)
      $ro = $tp.DocumentRange.GetAttributeValue([System.Windows.Automation.TextPattern]::IsReadOnlyAttribute)
      if (($ro -is [bool]) -and (-not $ro)) { return $true }
    } catch {}
  } catch {}
  return $false
}

function Get-EditableFocus([long]$expectedHwnd, [uint32]$fgPid) {
  for ($attempt = 0; $attempt -lt 8; $attempt++) {
    try {
      if ([XiaoyiDictationInjector]::GetForegroundWindow().ToInt64() -ne $expectedHwnd) { Start-Sleep -Milliseconds 150; continue }
      $wpid = [uint32]0
      [void][XiaoyiDictationInjector]::GetWindowThreadProcessId([IntPtr]$expectedHwnd, [ref]$wpid)
      if ($wpid -ne $fgPid) { Start-Sleep -Milliseconds 150; continue }
      $snap = Get-FocusSnapshot
      if ($null -ne $snap) {
        if (Test-EditableElement $snap.Element) { $snap.Mode = "uia_edit"; return $snap }
        if (Test-CustomWeixinFocus $snap $expectedHwnd $fgPid) { $snap.Mode = "custom_window_focus"; return $snap }
        if (Test-WindowFocusFallback $snap $expectedHwnd $fgPid) { $snap.Mode = "window_focus"; return $snap }
      } elseif (Test-WindowProfileMatch $expectedHwnd $fgPid) {
        return @{ Element = $null; RuntimeId = ""; ProcessId = [int]$fgPid; NativeWindowHandle = $expectedHwnd; ControlType = "ControlType.Window"; Enabled = $true; Focusable = $false; Offscreen = $false; Mode = "window_focus" }
      }
    } catch {}
    Start-Sleep -Milliseconds 150
  }
  return $null
}

# WeChat-only fallback for its custom Qt-drawn chat input. This NEVER grants
# auto-submit: Weixin.exe is not in chatWindowMatchers, so kind is "" and the
# caller gets submitted=false / not_chat_window. The caller uses clipboard paste
# for this mode instead of SendInput Unicode text.
function Test-CustomWeixinFocus($snap, [long]$expectedHwnd, [uint32]$fgPid) {
  try {
    if ($null -eq $snap) { return $false }
    $cur = $snap.Element.Current
    if (-not $cur.IsEnabled -or $cur.IsOffscreen -or -not $cur.HasKeyboardFocus) { return $false }
    if ($cur.ControlType.ProgrammaticName -ne "ControlType.Window") { return $false }
    if ($cur.NativeWindowHandle -ne $expectedHwnd) { return $false }
    if ($cur.ProcessId -ne $fgPid) { return $false }
    if ([XiaoyiDictationInjector]::GetForegroundWindow().ToInt64() -ne $expectedHwnd) { return $false }
    $proc = Get-Process -Id $fgPid -ErrorAction Stop
    if (($proc.ProcessName + ".exe") -ine "Weixin.exe") { return $false }
    if ([XiaoyiDictationInjector]::WindowClass([IntPtr]$expectedHwnd) -ne "Qt51514QWindowIcon") { return $false }
    if (-not [XiaoyiDictationInjector]::NativeWindowVisible([IntPtr]$expectedHwnd)) { return $false }
    if (-not [XiaoyiDictationInjector]::NativeWindowEnabled([IntPtr]$expectedHwnd)) { return $false }
    $wpid = [uint32]0
    $tid = [XiaoyiDictationInjector]::GetWindowThreadProcessId([IntPtr]$expectedHwnd, [ref]$wpid)
    if ($tid -eq 0 -or $wpid -ne $fgPid) { return $false }
    if ([XiaoyiDictationInjector]::GetNativeFocusHwnd($tid).ToInt64() -ne $expectedHwnd) { return $false }
    return $true
  } catch { return $false }
}

# 通用"整窗焦点"兜底：给 UIA 读不到内部控件的 Chromium 壳应用（如 WorkBuddy）。
# 只有注册表 profile 显式声明 focusFallback="window" 才认：焦点=带键盘焦点的顶层窗口本身。
function Test-WindowProfileMatch([long]$expectedHwnd, [uint32]$fgPid) {
  try {
    if ([XiaoyiDictationInjector]::GetForegroundWindow().ToInt64() -ne $expectedHwnd) { return $false }
    $pr = Resolve-Profile $expectedHwnd $fgPid
    if ($null -eq $pr) { return $false }
    if (-not ($pr.focusFallback -eq "window")) { return $false }
    return $true
  } catch { return $false }
}

function Test-WindowFocusFallback($snap, [long]$expectedHwnd, [uint32]$fgPid) {
  try {
    # 整窗焦点兜底：UIA 焦点元素是 Window / Document / 拿不到，都不看；
    # 只看"前台窗口是否属于显式声明 focusFallback=window 的 profile"。
    return (Test-WindowProfileMatch $expectedHwnd $fgPid)
  } catch { return $false }
}

$script:InjectorVer = "2026-12-27c"
$script:SyncLock = $null
# 失败瞬间的只读诊断（判断"可编辑焦点"每一步的结果），随 TARGET_NOT_EDITABLE 一并回传。
function Get-FocusDiagnostics([long]$expectedHwnd, [uint32]$fgPid) {
  try {
    $snap = Get-FocusSnapshot
    $pr = Resolve-Profile $expectedHwnd $fgPid
    $snapNull = ($null -eq $snap)
    $ct = ""; $nwh = [long]0; $fpid = [int]0; $hf = $false; $en = $false; $off = $false
    $editable = $false; $weixin = $false; $winFb = $false; $hasFn = $false
    if (-not $snapNull) {
      $cur = $snap.Element.Current
      $ct = [string]$snap.ControlType
      $nwh = [long]$snap.NativeWindowHandle
      $fpid = [int]$snap.ProcessId
      $hf = [bool]$cur.HasKeyboardFocus
      $en = [bool]$cur.IsEnabled
      $off = [bool]$cur.IsOffscreen
      $editable = [bool](Test-EditableElement $snap.Element)
      $weixin = [bool](Test-CustomWeixinFocus $snap $expectedHwnd $fgPid)
      $hasFn = [bool](Get-Command Test-WindowFocusFallback -ErrorAction SilentlyContinue)
      if ($hasFn) { $winFb = [bool](Test-WindowFocusFallback $snap $expectedHwnd $fgPid) }
    }
    $profId = ""
    $fb = ""
    if ($null -ne $pr) {
      $profId = [string]$pr.id
      try { $fb = [string]$pr.focusFallback } catch { $fb = "" }
    }
    $d = [ordered]@{
      ver = $script:InjectorVer
      fg = [long][XiaoyiDictationInjector]::GetForegroundWindow().ToInt64()
      want = $expectedHwnd
      fgPid = [int]$fgPid
      snapNull = $snapNull
      ct = $ct
      nwh = $nwh
      pid = $fpid
      focus = $hf
      enabled = $en
      offscreen = $off
      editable = $editable
      weixin = $weixin
      hasFallbackFn = $hasFn
      windowFallback = $winFb
      profileMatch = [bool](Test-WindowProfileMatch $expectedHwnd $fgPid)
      profile = $profId
      focusFallback = $fb
    }
    return ($d | ConvertTo-Json -Compress)
  } catch { return "DIAG_ERR" }
}

function Test-SameFocusedIdentity($snap, [long]$expectedHwnd, [uint32]$fgPid) {
  if ($null -eq $snap) { return $false }
  try {
    if ([XiaoyiDictationInjector]::GetForegroundWindow().ToInt64() -ne $expectedHwnd) { return $false }
    $wpid = [uint32]0
    [void][XiaoyiDictationInjector]::GetWindowThreadProcessId([IntPtr]$expectedHwnd, [ref]$wpid)
    if ($wpid -ne $fgPid) { return $false }
    if ($snap.ContainsKey("Mode") -and $snap.Mode -eq "window_focus") {
      return (Test-WindowProfileMatch $expectedHwnd $fgPid)
    }
    $now = Get-FocusSnapshot
    if ($null -eq $now) { return $false }
    if ($now.RuntimeId -ne $snap.RuntimeId) { return $false }
    if ($now.ProcessId -ne $snap.ProcessId) { return $false }
    if ($now.NativeWindowHandle -ne $snap.NativeWindowHandle) { return $false }
    if ($snap.ContainsKey("Mode") -and $snap.Mode -eq "custom_window_focus") {
      if (-not (Test-CustomWeixinFocus $now $expectedHwnd $fgPid)) { return $false }
      return $true
    }
    if (-not (Test-EditableElement $now.Element)) { return $false }
    return $true
  } catch { return $false }
}

$tabChar = [string][char]9
# 内置 profiles.json + 用户 profiles.local.json 覆盖/追加/禁用；每次解析前检查 mtime，无需重启桥。
$script:profiles = @()
$script:profilesStamp = ""
$profilesFile = $ProfilesPath
if ([string]::IsNullOrEmpty($profilesFile)) { $profilesFile = Join-Path $PSScriptRoot "profiles.json" }
if ([string]::IsNullOrEmpty($LocalProfilesPath)) { $LocalProfilesPath = Join-Path (Split-Path -Parent $profilesFile) "profiles.local.json" }
function Get-RegistryStamp {
  $parts = @()
  foreach ($f in @($profilesFile, $LocalProfilesPath)) {
    try { $parts += ([string](Get-Item -LiteralPath $f -ErrorAction Stop).LastWriteTimeUtc.Ticks) } catch { $parts += "0" }
  }
  return ($parts -join ":")
}
function Get-Profiles {
  $stamp = Get-RegistryStamp
  if ($stamp -eq $script:profilesStamp -and $null -ne $script:profiles) { return $script:profiles }
  $byId = [ordered]@{}
  if (Test-Path -LiteralPath $profilesFile) {
    try {
      $pj = Get-Content -LiteralPath $profilesFile -Raw -Encoding UTF8 | ConvertFrom-Json
      foreach ($p in @($pj.profiles)) { if ($null -ne $p -and -not [string]::IsNullOrWhiteSpace([string]$p.id)) { $byId[[string]$p.id] = $p } }
    } catch { $byId = [ordered]@{} }
  }
  if (Test-Path -LiteralPath $LocalProfilesPath) {
    try {
      $lj = Get-Content -LiteralPath $LocalProfilesPath -Raw -Encoding UTF8 | ConvertFrom-Json
      foreach ($p in @($lj.profiles)) { if ($null -ne $p -and -not [string]::IsNullOrWhiteSpace([string]$p.id)) { $byId[[string]$p.id] = $p } }
      foreach ($id in @($lj.disabled)) { if ($byId.Contains([string]$id)) { $byId.Remove([string]$id) } }
    } catch {}
  }
  $script:profiles = @($byId.Values)
  $script:profilesStamp = $stamp
  return $script:profiles
}
function Resolve-Profile([long]$expectedHwnd, [uint32]$fgPid) {
  try {
    if ([XiaoyiDictationInjector]::GetForegroundWindow().ToInt64() -ne $expectedHwnd) { return $null }
    $proc = Get-Process -Id $fgPid -ErrorAction Stop
    $exe = $proc.ProcessName + ".exe"
    $title = [XiaoyiDictationInjector]::WindowTitle([IntPtr]$expectedHwnd)
    $cls = [XiaoyiDictationInjector]::WindowClass([IntPtr]$expectedHwnd)
    foreach ($p in @(Get-Profiles)) {
      $m = $p.match
      if ($null -eq $m) { continue }
      $exeOk = $true
      if ($m.exe) {
        $exeOk = $false
        foreach ($e in $m.exe) { if ($exe -ieq ([string]$e)) { $exeOk = $true; break } }
      }
      if (-not $exeOk) { continue }
      $classOk = $true
      if ($m.windowClass) {
        $classOk = $false
        foreach ($c in $m.windowClass) { if ($cls -ieq ([string]$c)) { $classOk = $true; break } }
      }
      if (-not $classOk) { continue }
      $titleOk = $true
      if ($m.titleRegex) { $titleOk = ($title -match ([string]$m.titleRegex)) }
      elseif ($m.titleContains) {
        $titleOk = $false
        foreach ($t in $m.titleContains) {
          if ($title.IndexOf([string]$t, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) { $titleOk = $true; break }
        }
      }
      elseif (-not ($m.titleAny -eq $true)) { $titleOk = $false }
      if (-not $titleOk) { continue }
      if ($p.requireChatFocus -eq $true -and $null -eq $p.focus) { continue }
      # 焦点规则（例如 Qoder CN 必须是它的消息输入框才算聊天窗口）
      if ($null -ne $p.focus) {
        try {
          $fs = Get-FocusSnapshot
          if ($null -eq $fs) { continue }
          if ($fs.ProcessId -ne [int]$fgPid) {
            # 允许同 exe 的子进程（Chromium 渲染进程）持有焦点元素，例如 WorkBuddy AI
            $sameApp = $false
            try { $fproc = Get-Process -Id ([int]$fs.ProcessId) -ErrorAction Stop; if (($fproc.ProcessName + ".exe") -ieq $exe) { $sameApp = $true } } catch {}
            if (-not $sameApp) { continue }
          }
          if ($p.focus.controlType -and ($fs.ControlType -ne ([string]$p.focus.controlType))) { continue }
          $fc = $fs.Element.Current
          if ($p.focus.frameworkId -and ([string]$fc.FrameworkId -ne [string]$p.focus.frameworkId)) { continue }
          if ($p.focus.classNameContains) {
            $clsOk = $false
            foreach ($cc in $p.focus.classNameContains) { if ($fc.ClassName -like ("*" + [string]$cc + "*")) { $clsOk = $true; break } }
            if (-not $clsOk) { continue }
          }
          if ($p.focus.excludeClassNameContains) {
            $excluded = $false
            foreach ($cc in $p.focus.excludeClassNameContains) { if ($fc.ClassName -like ("*" + [string]$cc + "*")) { $excluded = $true; break } }
            if ($excluded) { continue }
          }
          if ($p.focus.nameContains) {
            $nameOk = $false
            foreach ($nn in $p.focus.nameContains) { if (([string]$fc.Name).IndexOf([string]$nn, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) { $nameOk = $true; break } }
            if (-not $nameOk) { continue }
          }
          if ($p.focus.nameEquals -and ($fc.Name -ne ([string]$p.focus.nameEquals))) { continue }
          if (-not (Test-EditableElement $fs.Element)) { continue }
        } catch { continue }
      }
      return $p
    }
  } catch {}
  return $null
}
function Test-FocusGuardedWindow([long]$expectedHwnd, [uint32]$fgPid) {
  try {
    $proc = Get-Process -Id $fgPid -ErrorAction Stop
    $exe = $proc.ProcessName + ".exe"
    $title = [XiaoyiDictationInjector]::WindowTitle([IntPtr]$expectedHwnd)
    $cls = [XiaoyiDictationInjector]::WindowClass([IntPtr]$expectedHwnd)
    foreach ($p in @(Get-Profiles)) {
      if ($null -eq $p.focus -and $p.requireChatFocus -ne $true) { continue }
      $m = $p.match; if ($null -eq $m) { continue }
      $ok = $true
      if ($m.exe) { $ok = $false; foreach ($e in $m.exe) { if ($exe -ieq ([string]$e)) { $ok = $true; break } }; if (-not $ok) { continue } }
      if ($m.windowClass) { $ok = $false; foreach ($c in $m.windowClass) { if ($cls -ieq ([string]$c)) { $ok = $true; break } }; if (-not $ok) { continue } }
      if ($m.titleRegex) { if (-not ($title -match ([string]$m.titleRegex))) { continue } }
      elseif ($m.titleContains) { $ok = $false; foreach ($t in $m.titleContains) { if ($title.IndexOf([string]$t, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) { $ok = $true; break } }; if (-not $ok) { continue } }
      elseif (-not ($m.titleAny -eq $true)) { continue }
      return $true
    }
  } catch {}
  return $false
}
if ($env:XIAOYI_VALIDATE_PROFILES_ONLY -eq "1") {
  @(Get-Profiles | ForEach-Object { @{ id = [string]$_.id; send = ($_.send -eq $true); requireChatFocus = ($_.requireChatFocus -eq $true) } }) | ConvertTo-Json -Compress -Depth 4
  exit 0
}
while ($true) {
  [void](Get-Profiles)
  try { $line = [Console]::In.ReadLine() } catch { break }
  if ($null -eq $line) { break }
  if ($line.Length -eq 0) { continue }
  $flds = $line.Split([char]9)
  if ($flds.Length -lt 2) { continue }
  $id = $flds[0]
  $b64 = $flds[1]
  $autoSubmit = ($flds.Length -ge 3 -and $flds[2] -eq "1")
  if ($b64 -eq "__foreground_kind__") {
    $kind = ""
    try {
      $fh = [XiaoyiDictationInjector]::GetForegroundWindow()
      if ($fh -ne [IntPtr]::Zero) {
        $fpid = [uint32]0
        [void][XiaoyiDictationInjector]::GetWindowThreadProcessId($fh, [ref]$fpid)
        $pr = Resolve-Profile $fh.ToInt64() $fpid
        if ($null -ne $pr) { $kind = [string]$pr.id }
      }
    } catch {}
    [Console]::Out.WriteLine($id + $tabChar + "KIND" + $tabChar + $kind)
    [Console]::Out.Flush()
    continue
  }
  if ($b64 -eq "__sync_begin__") {
    $res = "ERR" + $tabChar + "TARGET_NOT_EDITABLE" + $tabChar + "0"
    try {
      $h = [XiaoyiDictationInjector]::GetForegroundWindow()
      if ($h -eq [IntPtr]::Zero) { $res = "ERR" + $tabChar + "NO_FOREGROUND" + $tabChar + "0" }
      else {
        $fgPid = [uint32]0
        [void][XiaoyiDictationInjector]::GetWindowThreadProcessId($h, [ref]$fgPid)
        $focus = Get-EditableFocus $h.ToInt64() $fgPid
        if ($null -eq $focus -or -not $focus.ContainsKey("Mode") -or $focus.Mode -ne "uia_edit") {
          $res = "ERR" + $tabChar + "TARGET_NOT_EDITABLE" + $tabChar + "0"
        } else {
          $script:SyncLock = @{
            Hwnd = [long]$h.ToInt64()
            Pid = [int]$focus.ProcessId
            RuntimeId = [string]$focus.RuntimeId
            ClassName = $(try { [string]$focus.Element.Current.ClassName } catch { "" })
            LastText = ""
          }
          $res = "OK" + $tabChar + "0" + $tabChar + "0"
        }
      }
    } catch { $res = "ERR" + $tabChar + "INJECT_FAILED" + $tabChar + "0" }
    [Console]::Out.WriteLine($id + $tabChar + $res)
    [Console]::Out.Flush()
    continue
  }
  if ($b64 -eq "__sync_update__") {
    $res = "ERR" + $tabChar + "SYNC_NOT_STARTED" + $tabChar + "0"
    try {
      if ($null -ne $script:SyncLock) {
        $lock = $script:SyncLock
        $h = [XiaoyiDictationInjector]::GetForegroundWindow()
        if ($h -eq [IntPtr]::Zero -or $h.ToInt64() -ne [long]$lock.Hwnd) {
          $res = "ERR" + $tabChar + "SYNC_TARGET_CHANGED" + $tabChar + "0"
        } else {
          $fgPid = [uint32]0
          [void][XiaoyiDictationInjector]::GetWindowThreadProcessId($h, [ref]$fgPid)
          $focus = Get-EditableFocus $h.ToInt64() $fgPid
          $focusClass = ""
          if ($null -ne $focus -and $focus.ContainsKey("Element")) {
            try { $focusClass = [string]$focus.Element.Current.ClassName } catch { $focusClass = "" }
          }
          $sameFocus = ($null -ne $focus -and $focus.ContainsKey("Mode") -and $focus.Mode -eq "uia_edit" -and
                        [int]$focus.ProcessId -eq [int]$lock.Pid -and [string]$focus.RuntimeId -eq [string]$lock.RuntimeId)
          # WPS 表格：选中单元格是 KxEtView，落下第一个字符后会合法地切到
          # KxetEditBoxWindow。只放行这一次同进程切换，其他焦点变化仍立即停机。
          $spreadsheetEditTransition = ($null -ne $focus -and $focus.ContainsKey("Mode") -and $focus.Mode -eq "uia_edit" -and
                        [int]$focus.ProcessId -eq [int]$lock.Pid -and [string]$lock.ClassName -eq "KxEtView" -and $focusClass -eq "KxetEditBoxWindow")
          if (-not $sameFocus -and -not $spreadsheetEditTransition) {
            $res = "ERR" + $tabChar + "SYNC_TARGET_CHANGED" + $tabChar + "0"
          } else {
            $nextText = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String([string]$flds[2]))
            $nextText = [XiaoyiDictationInjector]::NormalizeSyncText($nextText)
            $res = [XiaoyiDictationInjector]::ApplySyncText([string]$lock.LastText, $nextText, $h.ToInt64())
            if ($res.StartsWith("OK" + $tabChar)) {
              $lock.LastText = $nextText
              if ($spreadsheetEditTransition) {
                $lock.RuntimeId = [string]$focus.RuntimeId
                $lock.ClassName = $focusClass
              }
              $script:SyncLock = $lock
            }
            else { $script:SyncLock = $null }
          }
        }
      }
    } catch { $res = "ERR" + $tabChar + "INJECT_FAILED" + $tabChar + "0" }
    [Console]::Out.WriteLine($id + $tabChar + $res)
    [Console]::Out.Flush()
    continue
  }
  if ($b64 -eq "__sync_end__") {
    $script:SyncLock = $null
    [Console]::Out.WriteLine($id + $tabChar + "OK" + $tabChar + "0" + $tabChar + "0")
    [Console]::Out.Flush()
    continue
  }
  if ($b64 -eq "__paste_doubao_image__") {
    $res = "ERR" + $tabChar + "INJECT_FAILED" + $tabChar + "0"
    try {
      $imgPath = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String([string]$flds[2]))
      $expectedHwnd = [long]$flds[3]
      $h = [XiaoyiDictationInjector]::GetForegroundWindow()
      if ($h.ToInt64() -ne $expectedHwnd) { $res = "ERR" + $tabChar + "FOREGROUND_CHANGED" + $tabChar + "0" }
      else {
        $fgPid = [uint32]0
        [void][XiaoyiDictationInjector]::GetWindowThreadProcessId($h, [ref]$fgPid)
        $pr = Resolve-Profile $h.ToInt64() $fgPid
        $kind = ""; if ($null -ne $pr) { $kind = [string]$pr.id }
        $focusBefore = Get-EditableFocus $h.ToInt64() $fgPid
        if ($kind -ne "doubao") { $res = "ERR" + $tabChar + "TARGET_NOT_EDITABLE" + $tabChar + "0" }
        elseif ($null -eq $focusBefore -or -not $focusBefore.ContainsKey("Mode") -or $focusBefore.Mode -ne "uia_edit") { $res = "ERR" + $tabChar + "TARGET_NOT_EDITABLE" + $tabChar + "0" }
        else { $res = [XiaoyiDictationInjector]::PasteImageDoubao($imgPath, $expectedHwnd) }
      }
    } catch { $res = "ERR" + $tabChar + "INJECT_FAILED" + $tabChar + "0" }
    [Console]::Out.WriteLine($id + $tabChar + $res)
    [Console]::Out.Flush()
    continue
  }
  if ($b64 -eq "__paste_doubao_file__") {
    $res = "ERR" + $tabChar + "INJECT_FAILED" + $tabChar + "0"
    try {
      $imgPath = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String([string]$flds[2]))
      $expectedHwnd = [long]$flds[3]
      $h = [XiaoyiDictationInjector]::GetForegroundWindow()
      if ($h.ToInt64() -ne $expectedHwnd) { $res = "ERR" + $tabChar + "FOREGROUND_CHANGED" + $tabChar + "0" }
      else {
        $fgPid = [uint32]0
        [void][XiaoyiDictationInjector]::GetWindowThreadProcessId($h, [ref]$fgPid)
        $pr = Resolve-Profile $h.ToInt64() $fgPid
        $kind = ""; if ($null -ne $pr) { $kind = [string]$pr.id }
        $focusBefore = Get-EditableFocus $h.ToInt64() $fgPid
        if ($kind -ne "doubao") { $res = "ERR" + $tabChar + "TARGET_NOT_EDITABLE" + $tabChar + "0" }
        elseif ($null -eq $focusBefore -or -not $focusBefore.ContainsKey("Mode") -or $focusBefore.Mode -ne "uia_edit") { $res = "ERR" + $tabChar + "TARGET_NOT_EDITABLE" + $tabChar + "0" }
        else { $res = [XiaoyiDictationInjector]::PasteFileDoubao($imgPath, $expectedHwnd) }
      }
    } catch { $res = "ERR" + $tabChar + "INJECT_FAILED" + $tabChar + "0" }
    [Console]::Out.WriteLine($id + $tabChar + $res)
    [Console]::Out.Flush()
    continue
  }
  if ($b64 -eq "__doubao_enter__") {
    $res = "ERR" + $tabChar + "INJECT_FAILED" + $tabChar + "0"
    try {
      $expectedHwnd = [long]$flds[2]
      $h = [XiaoyiDictationInjector]::GetForegroundWindow()
      if ($h.ToInt64() -ne $expectedHwnd) { $res = "ERR" + $tabChar + "FOREGROUND_CHANGED" + $tabChar + "0" }
      else {
        $fgPid = [uint32]0
        [void][XiaoyiDictationInjector]::GetWindowThreadProcessId($h, [ref]$fgPid)
        $pr = Resolve-Profile $h.ToInt64() $fgPid
        $kind = ""; if ($null -ne $pr) { $kind = [string]$pr.id }
        $focusBefore = Get-EditableFocus $h.ToInt64() $fgPid
        if ($kind -ne "doubao") { $res = "ERR" + $tabChar + "TARGET_NOT_EDITABLE" + $tabChar + "0" }
        elseif ($null -eq $focusBefore -or -not $focusBefore.ContainsKey("Mode") -or $focusBefore.Mode -ne "uia_edit") { $res = "ERR" + $tabChar + "TARGET_NOT_EDITABLE" + $tabChar + "0" }
        else {
          $sub = [XiaoyiDictationInjector]::SubmitReturn($h.ToInt64())
          if ($sub -eq "OK") { $res = "OK" + $tabChar + "0" + $tabChar + "0" } else { $res = $sub }
        }
      }
    } catch { $res = "ERR" + $tabChar + "INJECT_FAILED" + $tabChar + "0" }
    [Console]::Out.WriteLine($id + $tabChar + $res)
    [Console]::Out.Flush()
    continue
  }
  if ($b64 -eq "__paste_image__") {
    $res = "ERR" + $tabChar + "INJECT_FAILED" + $tabChar + "0"
    try {
      $imgPath = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String([string]$flds[2]))
      $expectedHwnd = [long]$flds[3]
      $expectedProfile = if ($flds.Length -ge 5) { [string]$flds[4] } else { "" }
      $h = [XiaoyiDictationInjector]::GetForegroundWindow()
      if ($h.ToInt64() -ne $expectedHwnd) { $res = "ERR" + $tabChar + "FOREGROUND_CHANGED" + $tabChar + "0" }
      else {
        $fgPid = [uint32]0
        [void][XiaoyiDictationInjector]::GetWindowThreadProcessId($h, [ref]$fgPid)
        $pr = Resolve-Profile $h.ToInt64() $fgPid
        $kind = ""; if ($null -ne $pr) { $kind = [string]$pr.id }
        $focusBefore = Get-EditableFocus $h.ToInt64() $fgPid
        if ($kind -ne $expectedProfile -or $null -eq $pr.attachments -or $pr.attachments.image -ne $true) { $res = "ERR" + $tabChar + "TARGET_NOT_EDITABLE" + $tabChar + "0" }
        elseif ($null -eq $focusBefore -or -not $focusBefore.ContainsKey("Mode") -or -not (($focusBefore.Mode -eq "uia_edit") -or ($focusBefore.Mode -eq "window_focus" -and $null -ne $pr -and $pr.focusFallback -eq "window"))) { $res = "ERR" + $tabChar + "TARGET_NOT_EDITABLE" + $tabChar + "0" }
        else { $res = [XiaoyiDictationInjector]::PasteImageDoubao($imgPath, $expectedHwnd) }
      }
    } catch { $res = "ERR" + $tabChar + "INJECT_FAILED" + $tabChar + "0" }
    [Console]::Out.WriteLine($id + $tabChar + $res)
    [Console]::Out.Flush()
    continue
  }
  if ($b64 -eq "__paste_file__") {
    $res = "ERR" + $tabChar + "INJECT_FAILED" + $tabChar + "0"
    try {
      $filePath = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String([string]$flds[2]))
      $expectedHwnd = [long]$flds[3]
      $expectedProfile = if ($flds.Length -ge 5) { [string]$flds[4] } else { "" }
      $h = [XiaoyiDictationInjector]::GetForegroundWindow()
      if ($h.ToInt64() -ne $expectedHwnd) { $res = "ERR" + $tabChar + "FOREGROUND_CHANGED" + $tabChar + "0" }
      else {
        $fgPid = [uint32]0
        [void][XiaoyiDictationInjector]::GetWindowThreadProcessId($h, [ref]$fgPid)
        $pr = Resolve-Profile $h.ToInt64() $fgPid
        $kind = ""; if ($null -ne $pr) { $kind = [string]$pr.id }
        $focusBefore = Get-EditableFocus $h.ToInt64() $fgPid
        if ($kind -ne $expectedProfile -or $null -eq $pr.attachments -or $pr.attachments.file -ne $true) { $res = "ERR" + $tabChar + "TARGET_NOT_EDITABLE" + $tabChar + "0" }
        elseif ($null -eq $focusBefore -or -not $focusBefore.ContainsKey("Mode") -or -not (($focusBefore.Mode -eq "uia_edit") -or ($focusBefore.Mode -eq "window_focus" -and $null -ne $pr -and $pr.focusFallback -eq "window"))) { $res = "ERR" + $tabChar + "TARGET_NOT_EDITABLE" + $tabChar + "0" }
        else { $res = [XiaoyiDictationInjector]::PasteFileDoubao($filePath, $expectedHwnd) }
      }
    } catch { $res = "ERR" + $tabChar + "INJECT_FAILED" + $tabChar + "0" }
    [Console]::Out.WriteLine($id + $tabChar + $res)
    [Console]::Out.Flush()
    continue
  }
  if ($b64 -eq "__enter__") {
    $res = "ERR" + $tabChar + "INJECT_FAILED" + $tabChar + "0"
    try {
      $expectedHwnd = [long]$flds[2]
      $expectedProfile = if ($flds.Length -ge 4) { [string]$flds[3] } else { "" }
      $h = [XiaoyiDictationInjector]::GetForegroundWindow()
      if ($h.ToInt64() -ne $expectedHwnd) { $res = "ERR" + $tabChar + "FOREGROUND_CHANGED" + $tabChar + "0" }
      else {
        $fgPid = [uint32]0
        [void][XiaoyiDictationInjector]::GetWindowThreadProcessId($h, [ref]$fgPid)
        $pr = Resolve-Profile $h.ToInt64() $fgPid
        $kind = ""; if ($null -ne $pr) { $kind = [string]$pr.id }
        $focusBefore = Get-EditableFocus $h.ToInt64() $fgPid
        if ($kind -ne $expectedProfile -or $null -eq $pr -or $pr.send -ne $true) { $res = "ERR" + $tabChar + "TARGET_NOT_EDITABLE" + $tabChar + "0" }
        elseif ($null -eq $focusBefore -or -not $focusBefore.ContainsKey("Mode") -or -not (($focusBefore.Mode -eq "uia_edit") -or ($focusBefore.Mode -eq "window_focus" -and $null -ne $pr -and $pr.focusFallback -eq "window"))) { $res = "ERR" + $tabChar + "TARGET_NOT_EDITABLE" + $tabChar + "0" }
        else {
          $sub = [XiaoyiDictationInjector]::SubmitReturn($h.ToInt64())
          if ($sub -eq "OK") { $res = "OK" + $tabChar + "0" + $tabChar + "0" } else { $res = $sub }
        }
      }
    } catch { $res = "ERR" + $tabChar + "INJECT_FAILED" + $tabChar + "0" }
    [Console]::Out.WriteLine($id + $tabChar + $res)
    [Console]::Out.Flush()
    continue
  }
  $res = ""
  $submitted = $false
  $submitReason = "auto_submit_off"
  try {
    $text = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($b64))
    $h = [XiaoyiDictationInjector]::GetForegroundWindow()
    if ($h -eq [IntPtr]::Zero) {
      $res = "ERR" + $tabChar + "NO_FOREGROUND" + $tabChar + "0"
    } else {
      $fgPid = [uint32]0
      [void][XiaoyiDictationInjector]::GetWindowThreadProcessId($h, [ref]$fgPid)
      $focusBefore = Get-EditableFocus $h.ToInt64() $fgPid
      if ($null -eq $focusBefore) {
        $res = "ERR" + $tabChar + "TARGET_NOT_EDITABLE" + $tabChar + "0" + $tabChar + (Get-FocusDiagnostics $h.ToInt64() $fgPid)
      } else {
        $kind = ""
        $profileSend = $false
        $writeMode = "sendinput"
        $hasNewline = ($text.IndexOf([char]10) -ge 0 -or $text.IndexOf([char]13) -ge 0)
        $pr = Resolve-Profile $h.ToInt64() $fgPid
        if ($null -ne $pr) { $kind = [string]$pr.id; $profileSend = ($pr.send -eq $true); if ($pr.writeMode) { $writeMode = [string]$pr.writeMode } }
        elseif (Test-FocusGuardedWindow $h.ToInt64() $fgPid) { $res = "ERR" + $tabChar + "TARGET_NOT_EDITABLE" + $tabChar + "0" }
        if ($res -ne "") {
        } elseif ($autoSubmit -and $profileSend -and $hasNewline) {
          # Never write partially: a plain Enter inside chat text would submit early/multiple times.
          $res = "ERR" + $tabChar + "CHAT_MULTILINE_REFUSED" + $tabChar + "0"
        } else {
          $isCustomWeixin = ($focusBefore.ContainsKey("Mode") -and $focusBefore.Mode -eq "custom_window_focus")
          if ($isCustomWeixin) {
            if ($kind -ne "wechat" -or $writeMode -ne "clipboard-paste") { $res = "ERR" + $tabChar + "TARGET_NOT_EDITABLE" + $tabChar + "0" }
            else { $res = [XiaoyiDictationInjector]::PasteExactWeixin($text, $h.ToInt64()) }
          } else {
            $res = [XiaoyiDictationInjector]::Send($text, $h.ToInt64())
          }
          if ($autoSubmit -and $res.StartsWith("OK" + $tabChar)) {
            if ([XiaoyiDictationInjector]::GetForegroundWindow().ToInt64() -ne $h.ToInt64()) {
              $submitReason = "focus_changed"
            } elseif (-not (Test-SameFocusedIdentity $focusBefore $h.ToInt64() $fgPid)) {
              $submitReason = "focus_identity_changed"
            } elseif ([string]::IsNullOrEmpty($kind) -or -not $profileSend) {
              $submitReason = if ([string]::IsNullOrEmpty($kind)) { "not_chat_window" } else { $kind }
            } else {
              $sub = [XiaoyiDictationInjector]::SubmitReturn($h.ToInt64())
              if ($sub -eq "OK") { $submitted = $true; $submitReason = $kind }
              else {
                $sp = $sub.Split([char]9)
                if ($sp.Length -ge 2) { $submitReason = $sp[1].ToLowerInvariant() } else { $submitReason = "submit_failed" }
              }
            }
            $res = $res + $tabChar + $(if ($submitted) { "1" } else { "0" }) + $tabChar + $submitReason
          }
        }
      }
    }
  } catch {
    $res = "ERR" + $tabChar + "INJECT_FAILED" + $tabChar + "0" + $tabChar + $_.Exception.GetType().Name
  }
  [Console]::Out.WriteLine($id + $tabChar + $res)
  [Console]::Out.Flush()
}
