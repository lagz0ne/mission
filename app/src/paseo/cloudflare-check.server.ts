import { accountId, type CloudAccount, type CloudKey } from "@repo/shared/cloudflare.ts";
import { resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

type Send = (url: string, init: RequestInit) => Promise<Response>;

export const cloudRequest = tag<Send>({
  label: "cloudflare.request",
  default: (url, init) => fetch(url, init),
});

const verified = z.object({
  success: z.literal(true),
  result: z.object({
    status: z.string(),
    expires_on: z.optional(z.nullable(z.iso.datetime({ offset: true }))),
  }),
});

const rejected = z.object({
  success: z.literal(false),
  errors: z.array(z.object({ code: z.number(), message: z.string() })),
});

const zone = z.object({ name: z.string(), account: z.object({ id: accountId, name: z.string() }) });

const page = z.object({
  success: z.literal(true),
  result: z.array(zone),
  result_info: z.optional(z.object({ total_pages: z.optional(z.int()) })),
});

const tunnels = z.object({ success: z.literal(true), result: z.array(z.unknown()) });
const unavailable = "Couldn’t check now. Try again later.";
type Seen = { accounts: CloudAccount[]; issue: string };
type Reply = { status: number; body: unknown };

/** No URL, error text or extra fields from a response are forwarded to the tab. */
export const cloudChecks = resource({
  label: "cloudflare.checks",
  depends: { send: cloudRequest },
  factory: ({ send }, { clock }) => {
    const self = {
      get: async (key: CloudKey, path: string): Promise<Reply> => {
        const response = await send("https://api.cloudflare.com/client/v4/" + path, {
          method: "GET",
          redirect: "error",
          signal: AbortSignal.timeout(8000),
          headers: { Authorization: "Bearer " + key.token },
        });
        if (response.status === 429 || response.status >= 500) throw Error(unavailable);
        return { status: response.status, body: await response.json() };
      },
      verify: async (key: CloudKey): Promise<boolean> => {
        const owner = key.owned ? "accounts/" + key.accountId : "user";
        const { status, body } = await self.get(key, owner + "/tokens/verify");
        if (status !== 200) {
          const bad = rejected.safeParse(body).data;
          if (bad?.errors.some((e) => e.code === 1000 && /^invalid api token$/i.test(e.message))) {
            return false;
          }
          throw Error(unavailable);
        }

        const { result } = verified.parse(body);
        if (["expired", "disabled", "invalid"].includes(result.status)) return false;
        if (result.status !== "active") throw Error(unavailable);
        return !result.expires_on || Date.parse(result.expires_on) > clock.currentTimeMillis();
      },
      domains: async (key: CloudKey): Promise<Seen> => {
        const groups = new Map<string, CloudAccount>();
        const collect = (zones: z.infer<typeof zone>[]) => {
          for (const { name, account } of zones) {
            const row = groups.get(account.id) ?? { ...account, domains: [] };
            row.domains.push(name);
            groups.set(row.id, row);
          }
        };

        for (let n = 1; ; n++) {
          const { status, body } = await self.get(key, "zones?per_page=50&page=" + n);
          if (status === 403) return { accounts: [], issue: "Can’t list domains" };
          if (status !== 200) throw Error(unavailable);
          const { result, result_info } = page.parse(body);

          collect(result);
          if (n >= (result_info?.total_pages ?? 1)) break;
        }
        return { accounts: [...groups.values()], issue: groups.size ? "" : "No domains visible" };
      },
      discover: async (key: CloudKey): Promise<Seen> => {
        const seen = await self.domains(key);
        const id = key.accountId;
        if (!id || seen.accounts.some((a) => a.id === id)) return seen;

        const reply = await self.get(key, "accounts/" + id + "/cfd_tunnel?per_page=1");
        if (reply.status === 403) {
          return { ...seen, issue: [seen.issue, "Can’t read tunnels"].filter(Boolean).join(" · ") };
        }
        if (reply.status !== 200 || !tunnels.safeParse(reply.body).success) {
          throw Error(unavailable);
        }

        seen.accounts.push({ id, name: id, domains: [] });
        return seen;
      },
      check: async (key: CloudKey): Promise<CloudKey> => {
        const attempt = clock.currentTimeMillis();
        try {
          if (!(await self.verify(key))) {
            return { ...key, works: false, checked: attempt, attempt, issue: "New key needed" };
          }
          const seen = await self.discover(key);
          if (JSON.stringify(seen).includes(key.token)) throw Error(unavailable);
          return { ...key, ...seen, works: true, checked: attempt, attempt };
        } catch {
          return { ...key, attempt, issue: unavailable };
        }
      },
    };
    return self;
  },
});
