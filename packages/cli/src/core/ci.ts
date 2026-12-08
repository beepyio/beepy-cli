/** True on a CI runner (`CI` set to anything but empty, 0 or false): no browser, nobody at the keyboard. */
export function isCi(env: Readonly<Record<string, string | undefined>>): boolean {
  const ci = env.CI ?? "";
  return ci !== "" && ci !== "0" && ci !== "false";
}
