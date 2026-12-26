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
    expires_on: z.pipe(
      z.optional(z.nullable(z.iso.datetime({ offset: true }))),
      z.transform((at) => (at ? Date.parse(at) : undefined)),
    ),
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
  result_info: z.optional(
    z.object({
      page: z.optional(z.int()),
      count: z.optional(z.int()),
      per_page: z.optional(z.int()),
      total_count: z.optional(z.int()),
      total_pages: z.optional(z.int()),
    }),
  ),
});

const tunnels = z.object({ success: z.literal(true), result: z.array(z.unknown()) });
const unavailable = "Couldn’t check now. Try again later.";
type Seen = { issue: string; complete: boolean };
type Accounts = Map<string, CloudAccount>;
type Checked = { key: CloudKey; complete: boolean };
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
      verify: async (key: CloudKey): Promise<Pick<CloudKey, "works" | "expires">> => {
        const owner = key.owned ? "accounts/" + key.accountId : "user";
        const { status, body } = await self.get(key, owner + "/tokens/verify");
        if (status !== 200) {
          const bad = rejected.safeParse(body).data;
          if (bad?.errors.some((e) => e.code === 1000 && /^invalid api token$/i.test(e.message))) {
            return { works: false, expires: undefined };
          }
          throw Error(unavailable);
        }

        const { result } = verified.parse(body);
        const expires = result.expires_on;
        if (["expired", "disabled", "invalid"].includes(result.status)) {
          return { works: false, expires };
        }
        if (result.status !== "active") throw Error(unavailable);
        return { works: expires === undefined || expires > clock.currentTimeMillis(), expires };
      },
      domains: async (key: CloudKey, groups: Accounts): Promise<Seen> => {
        const collect = (zones: z.infer<typeof zone>[]) => {
          for (const { name, account } of zones) {
            const row = groups.get(account.id) ?? { ...account, domains: [] };
            row.domains.push(name);
            groups.set(row.id, row);
          }
        };

        const partial: Seen = { issue: "Couldn’t list all domains", complete: false };
        // A missing account proves loss of access only after the whole list agrees.
        let pages = 0;
        let total: number | undefined;
        let count = 0;
        const fullPage = (
          info: NonNullable<z.infer<typeof page>["result_info"]>,
          n: number,
          size: number,
        ) => {
          if ((info.page ?? n) !== n || (info.count ?? size) !== size) return false;
          return n >= pages || (info.per_page ?? size) === size;
        };
        const read = (n: number, { result, result_info: info }: z.infer<typeof page>) => {
          collect(result);
          count += result.length;

          if (!info || info.total_pages === undefined) return false;
          if (n === 1) {
            pages = info.total_pages;
            total = info.total_count;
          }
          if (pages > 1 && result.length === 0) return false;
          return (
            info.total_pages === pages &&
            info.total_count === total &&
            fullPage(info, n, result.length)
          );
        };
        const done = () =>
          pages > 0 ? (total ?? count) === count : pages === 0 && total === 0 && count === 0;

        for (let n = 1; ; n++) {
          const { status, body } = await self.get(key, "zones?per_page=50&page=" + n);
          if (status === 403) return { issue: "Can’t list domains", complete: false };
          if (status !== 200) throw Error(unavailable);
          if (!read(n, page.parse(body))) return partial;
          if (n >= pages) break;
        }
        if (!done()) return partial;
        return {
          issue: groups.size ? "" : "No domains visible",
          complete: true,
        };
      },
      discover: async (key: CloudKey, groups: Accounts): Promise<Seen> => {
        const seen = await self.domains(key, groups);
        const id = key.accountId;
        if (!id || groups.has(id)) return seen;

        const reply = await self.get(key, "accounts/" + id + "/cfd_tunnel?per_page=1");
        if (reply.status === 403) {
          return {
            ...seen,
            complete: false,
            issue: [seen.issue, "Can’t read tunnels"].filter(Boolean).join(" · "),
          };
        }
        if (reply.status !== 200 || !tunnels.safeParse(reply.body).success) {
          throw Error(unavailable);
        }

        groups.set(id, { id, name: id, domains: [] });
        return seen;
      },
      check: async (key: CloudKey): Promise<Checked> => {
        const merge = (found: Accounts) => {
          const known = new Map(key.accounts.map((account) => [account.id, account]));
          for (const [id, account] of found) {
            const prior = known.get(id);
            const domains = [...new Set([...(prior?.domains ?? []), ...account.domains])];
            known.set(id, { ...account, domains });
          }
          return [...known.values()];
        };
        const attempt = clock.currentTimeMillis();
        try {
          const result = await self.verify(key);
          if (!result.works) {
            return {
              key: { ...key, ...result, checked: attempt, attempt, issue: "New key needed" },
              complete: false,
            };
          }

          // Keep the pages already read even if a later request fails.
          const found: Accounts = new Map();
          const { complete, issue } = await self.discover(key, found).catch(() => ({
            issue: unavailable,
            complete: false,
          }));
          const accounts = complete ? [...found.values()] : merge(found);
          if (JSON.stringify(accounts).includes(key.token)) throw Error(unavailable);
          return {
            key: { ...key, ...result, accounts, issue, checked: attempt, attempt },
            complete,
          };
        } catch {
          return { key: { ...key, attempt, issue: unavailable }, complete: false };
        }
      },
    };
    return self;
  },
});
