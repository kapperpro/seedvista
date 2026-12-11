# Gives a program its icon and the details that Windows shows about it.
param([string]$Program, [string]$Icon, [string]$Version)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
public static class Resources {
  [DllImport("kernel32", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr BeginUpdateResource(string file, bool deleteAll);
  [DllImport("kernel32", SetLastError = true)] static extern bool UpdateResource(IntPtr handle, IntPtr type, IntPtr name, ushort language, byte[] data, int size);
  [DllImport("kernel32", SetLastError = true)] static extern bool EndUpdateResource(IntPtr handle, bool discard);
  public static void Write(string program, byte[] icon, byte[] version) {
    IntPtr handle = BeginUpdateResource(program, false);
    if (handle == IntPtr.Zero) throw new Win32Exception();
    int count = BitConverter.ToUInt16(icon, 4);
    byte[] group = new byte[6 + count * 14];
    Array.Copy(icon, group, 6);
    for (int i = 0; i < count; i++) {
      int entry = 6 + i * 16;
      byte[] image = new byte[BitConverter.ToInt32(icon, entry + 8)];
      Array.Copy(icon, BitConverter.ToInt32(icon, entry + 12), image, 0, image.Length);
      Array.Copy(icon, entry, group, 6 + i * 14, 12);
      group[6 + i * 14 + 12] = (byte)(i + 1);
      Put(handle, 3, i + 1, image);
    }
    Put(handle, 14, 1, group);
    Put(handle, 16, 1, version);
    if (!EndUpdateResource(handle, false)) throw new Win32Exception();
  }
  static void Put(IntPtr handle, int type, int name, byte[] data) {
    if (!UpdateResource(handle, (IntPtr)type, (IntPtr)name, 1033, data, data.Length)) throw new Win32Exception();
  }
}
'@
[Resources]::Write($Program, [IO.File]::ReadAllBytes($Icon), [IO.File]::ReadAllBytes($Version))
