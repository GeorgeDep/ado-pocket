const RESOURCE = '499b84ac-1321-427f-aa17-267ca6975798';
const ANSWERS_WITHIN_MS = 45_000;
const SIGN_IN_WITHIN_MS = 15 * 60_000;
const CODE = /(https?:\/\/\S+).*?code\s+([A-Z0-9]{6,})/s;

export class SignInNeeded extends Error {}

export type Prompt = { url: string; code: string };
export type AzureCli = ReturnType<typeof createAzureCli>;

export const basic = (token: string) => `Basic ${Buffer.from(`:${token}`).toString('base64')}`;
export const cliInstalled = () => Bun.which('az', { PATH: process.env.PATH }) !== null;

const running = new Set<() => Promise<number>>();

/** Gives up whatever the Azure CLI is doing, such as waiting for a sign-in in the browser. */
export async function stopAzureCli(): Promise<void> {
  await Promise.all([...running].map((stop) => stop()));
}

/** Finds the code in what `az` says, and reads on to the end, or a full pipe would stop it. */
function promptIn(stream: ReadableStream<Uint8Array>): Promise<Prompt> {
  const found = Promise.withResolvers<Prompt>();
  (async () => {
    const decoder = new TextDecoder();
    let text = '';
    for await (const chunk of stream) {
      text += decoder.decode(chunk, { stream: true });
      const match = CODE.exec(text);
      if (match?.[1] && match[2]) found.resolve({ url: match[1], code: match[2] });
    }
    throw new Error('Azure did not offer a sign-in code');
  })().catch(found.reject);
  return found.promise;
}

const inTenant = (tenant: string | null) => (tenant ? ['--tenant', tenant] : []);

/** The Azure CLI with the sign-in that `folder` holds, or without one with the sign-in of this process. */
export function createAzureCli(folder?: string) {
  const own = {
    AZURE_CONFIG_DIR: folder,
    AZURE_CORE_LOGIN_EXPERIENCE_V2: 'off',
    AZURE_CORE_COLLECT_TELEMETRY: 'no',
  };

  function start(args: string[], within: number, given?: AbortSignal) {
    given?.throwIfAborted();
    const signal = AbortSignal.any([AbortSignal.timeout(within), ...(given ? [given] : [])]);
    const proc = Bun.spawn(['az', ...args], {
      // Without it, programs get the environment this one was started with and not what it has set since.
      env: { ...process.env, ...(folder ? own : {}) },
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
      detached: true,
    });
    // `az` can be a script that starts the real program, which only a signal to the whole group reaches.
    const stop = () => {
      if (proc.exitCode === null && proc.signalCode === null) process.kill(-proc.pid);
      return proc.exited;
    };
    signal.addEventListener('abort', stop);
    running.add(stop);
    proc.exited.finally(() => {
      signal.removeEventListener('abort', stop);
      running.delete(stop);
    });
    return proc;
  }

  async function az(args: string[], within = ANSWERS_WITHIN_MS, signal?: AbortSignal): Promise<string> {
    const proc = start(args, within, signal);
    const [out, err, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    if (code === 0) return out;
    if (/az login|AADSTS|refresh token/i.test(err)) throw new SignInNeeded('Sign in with Microsoft again');
    throw new Error('The Azure CLI did not answer');
  }

  return {
    async accessToken(tenant: string | null): Promise<{ value: string; expiresAt: number }> {
      const out = await az([
        ...['account', 'get-access-token', '--resource', RESOURCE],
        ...[...inTenant(tenant), '-o', 'json'],
      ]);
      const token = JSON.parse(out) as { accessToken: string; expires_on: number };
      return { value: token.accessToken, expiresAt: Number(token.expires_on) * 1000 };
    },
    async tenants(): Promise<string[]> {
      const out = await az(['account', 'list', '--all', '--query', '[].tenantId', '-o', 'json']);
      return [...new Set(JSON.parse(out) as string[])];
    },
    async currentTenant(): Promise<string | null> {
      const out = await az(['account', 'show', '--query', 'tenantId', '-o', 'tsv']).catch(() => '');
      return out.trim() || null;
    },
    async person(): Promise<string | null> {
      const out = await az(['account', 'show', '--query', 'user.name', '-o', 'tsv']).catch(() => '');
      return out.trim() || null;
    },
    async signInWithBrowser(tenant: string | null, signal?: AbortSignal): Promise<void> {
      const args = ['login', '--allow-no-subscriptions', ...inTenant(tenant), '-o', 'none'];
      await az(args, SIGN_IN_WITHIN_MS, signal);
    },
    signInWithCode(
      tenant: string | null,
      signal?: AbortSignal,
    ): { prompt: Promise<Prompt>; done: Promise<void> } {
      const args = [
        'login',
        '--use-device-code',
        '--allow-no-subscriptions',
        '-o',
        'none',
        ...inTenant(tenant),
      ];
      const proc = start(args, SIGN_IN_WITHIN_MS, signal);
      const done = proc.exited.then((code) => {
        if (code !== 0) throw new SignInNeeded('The sign-in was not finished');
      });
      done.catch(() => {});
      return { prompt: promptIn(proc.stderr), done };
    },
    async signOut(): Promise<void> {
      await az(['account', 'clear']).catch(() => {});
    },
  };
}
