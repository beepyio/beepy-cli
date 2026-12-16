// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery LTD
import { win32 } from "node:path";
import type { Runtime } from "./runtime.js";

/** Windows' own folder, from `SystemRoot`; programs are run by full path so a file of the same name elsewhere never runs. */
export function windowsSystemDir(env: Readonly<Record<string, string | undefined>>): string {
  const root = env.SystemRoot ?? env.SYSTEMROOT ?? "C:\\Windows";
  return win32.join(root, "System32");
}

const systemDir = (rt: Runtime): string => windowsSystemDir(rt.env);

export const powershellPath = (rt: Runtime): string =>
  win32.join(systemDir(rt), "WindowsPowerShell", "v1.0", "powershell.exe");

export const icaclsPath = (rt: Runtime): string => win32.join(systemDir(rt), "icacls.exe");

/**
 * The Credential Manager calls (`CredWriteW` / `CredReadW` / `CredDeleteW` in advapi32), compiled by PowerShell's
 * `Add-Type`. Generic credentials, kept on this computer only (`CRED_PERSIST_LOCAL_MACHINE`: never copied to a roaming
 * profile). The secret is held as UTF-16, as Windows shows it, and wiped from the buffers it passed through.
 */
const CREDENTIALS_CS = `using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
public static class BeepyCredentials {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  private struct Credential {
    public int Flags;
    public int Type;
    public string TargetName;
    public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public int CredentialBlobSize;
    public IntPtr CredentialBlob;
    public int Persist;
    public int AttributeCount;
    public IntPtr Attributes;
    public string TargetAlias;
    public string UserName;
  }
  [DllImport("advapi32.dll", EntryPoint = "CredWriteW", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool CredWrite(ref Credential credential, int flags);
  [DllImport("advapi32.dll", EntryPoint = "CredReadW", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool CredRead(string target, int type, int flags, out IntPtr credential);
  [DllImport("advapi32.dll", EntryPoint = "CredDeleteW", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool CredDelete(string target, int type, int flags);
  [DllImport("advapi32.dll")]
  private static extern void CredFree(IntPtr buffer);
  private const int Generic = 1;
  private const int PersistLocalMachine = 2;
  private const int NotFound = 1168;
  public static void Write(string target, string user, string secret) {
    byte[] blob = Encoding.Unicode.GetBytes(secret);
    IntPtr buffer = Marshal.AllocHGlobal(blob.Length);
    try {
      Marshal.Copy(blob, 0, buffer, blob.Length);
      Credential c = new Credential();
      c.Type = Generic;
      c.TargetName = target;
      c.UserName = user;
      c.CredentialBlobSize = blob.Length;
      c.CredentialBlob = buffer;
      c.Persist = PersistLocalMachine;
      if (!CredWrite(ref c, 0)) throw new Win32Exception(Marshal.GetLastWin32Error());
    } finally {
      Marshal.Copy(new byte[blob.Length], 0, buffer, blob.Length);
      Marshal.FreeHGlobal(buffer);
      Array.Clear(blob, 0, blob.Length);
    }
  }
  public static string Read(string target) {
    IntPtr found;
    if (!CredRead(target, Generic, 0, out found)) {
      int error = Marshal.GetLastWin32Error();
      if (error == NotFound) return null;
      throw new Win32Exception(error);
    }
    try {
      Credential c = (Credential)Marshal.PtrToStructure(found, typeof(Credential));
      byte[] blob = new byte[c.CredentialBlobSize];
      if (blob.Length > 0) Marshal.Copy(c.CredentialBlob, blob, 0, blob.Length);
      string secret = Encoding.Unicode.GetString(blob);
      Array.Clear(blob, 0, blob.Length);
      return secret;
    } finally {
      CredFree(found);
    }
  }
  public static void Delete(string target) {
    if (!CredDelete(target, Generic, 0)) {
      int error = Marshal.GetLastWin32Error();
      if (error != NotFound) throw new Win32Exception(error);
    }
  }
}`;

export type CredentialOp = "get" | "set" | "delete";

/** Exit code of the `get` script when there is no such credential. */
export const CREDENTIAL_NOT_FOUND = 2;

/** What each script does after it read the target name (and, for `set`, the key) from stdin. */
const STEPS: Readonly<Record<CredentialOp, string>> = {
  get: [
    "$secret = [BeepyCredentials]::Read($target)",
    `if ($null -eq $secret) { exit ${String(CREDENTIAL_NOT_FOUND)} }`,
    "[Console]::Out.Write($secret)",
  ].join("\n"),
  set: [
    "$secret = [Console]::In.ReadLine()",
    "[BeepyCredentials]::Write($target, 'beepy-cli', $secret)",
  ].join("\n"),
  delete: "[BeepyCredentials]::Delete($target)",
};

/**
 * The whole PowerShell script for one call. It holds no key and no name: both come in on stdin, one per line, so the
 * key never appears on a command line, and a name can never change the script.
 */
export function credentialScript(op: CredentialOp): string {
  return [
    "$ErrorActionPreference = 'Stop'",
    `Add-Type -TypeDefinition @'\n${CREDENTIALS_CS}\n'@`,
    "$target = [Console]::In.ReadLine()",
    STEPS[op],
    "exit 0",
  ].join("\n");
}

/** `powershell.exe` arguments for one call: no profile, no prompts, the script as `-EncodedCommand` (UTF-16LE base64). */
export function credentialArgs(op: CredentialOp): string[] {
  const encoded = Buffer.from(credentialScript(op), "utf16le").toString("base64");
  return ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded];
}

/** The decoded script of a `powershell.exe` call made by `credentialArgs` (tests and fakes read it back). */
export function decodeCredentialArgs(args: readonly string[]): string | null {
  const at = args.indexOf("-EncodedCommand");
  const encoded = at === -1 ? undefined : args[at + 1];
  return encoded === undefined ? null : Buffer.from(encoded, "base64").toString("utf16le");
}

/** The Credential Manager entry name ("Internet or network address" in its window). */
export const credentialTarget = (account: string): string => `beepy-cli:${account}`;

/** `DOMAIN\user` (or `user`) of the person running beepy, for `icacls`; null when Windows did not say. */
export function windowsUser(rt: Runtime): string | null {
  const user = rt.env.USERNAME?.trim() ?? "";
  if (user === "") return null;
  const domain = rt.env.USERDOMAIN?.trim() ?? "";
  return domain === "" ? user : `${domain}\\${user}`;
}

/**
 * Makes a file readable by its owner only: the ACL inherited from its folder is removed and only the user gets full
 * control (the Windows form of 0600). False when it could not be done.
 */
export async function restrictToOwner(rt: Runtime, path: string): Promise<boolean> {
  const user = windowsUser(rt);
  if (user === null) return false;
  try {
    const r = await rt.exec(icaclsPath(rt), [path, "/inheritance:r", "/grant:r", `${user}:F`]);
    return r.code === 0;
  } catch {
    return false;
  }
}
