// HOME is always the owner's real home (os.userInfo().homedir), never the inherited variable: under
// a fake HOME macOS cannot find the login keychain and shows a "Keychain Not Found" modal offering to
// reset it. The app also runs with Chromium's mock keychain, so safeStorage never touches the
// owner's keychain.
import { userInfo } from "node:os";

// The few variables the app needs from this process's environment. Nothing
// else reaches it, its service or the CLI: no XDG_* or OPENCODE_* pointing at
// the owner's instance, and no tool settings (PNPM_HOME, NVM_DIR, …) that
// would make the confined CLI's tools answer for the owner's home.
const KEPT_ENV = ["USER", "LOGNAME", "SHELL", "PATH", "TMPDIR", "LANG", "LC_ALL"];

export const realHome = () => userInfo().homedir;

export const APP_SWITCHES = ["--use-mock-keychain"];

// Refuses an environment whose HOME is not the real home.
export const assertRealHome = (env: Readonly<Record<string, string | undefined>>, home: string) => {
  if (env["HOME"] !== home) {
    throw new Error(
      `refusing to launch the app with HOME=${env["HOME"] ?? "(unset)"}: it must be the real home ${home}, or macOS reports a missing keychain`,
    );
  }
};

export const cleanEnv = (
  source: Readonly<Record<string, string | undefined>> = process.env,
  home: string = realHome(),
): Record<string, string> => {
  const env = {
    HOME: home,
    ...Object.fromEntries(
      KEPT_ENV.flatMap((name) => {
        const value = source[name];
        return value === undefined ? [] : [[name, value]];
      }),
    ),
  };
  assertRealHome(env, home);
  return env;
};
