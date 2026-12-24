import {
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
  redirect,
} from "@tanstack/react-router";
import { createScope } from "@tinkered/core";
import { ScopeProvider, useResource } from "@tinkered/react";
import { createRoot } from "react-dom/client";

import "./style.css";
import { examples, states } from "@/paseo/one-fixtures";
import { OnePlace, ReadState } from "@/paseo/one-place";
import { PhonePlaces, Rail } from "@/shell/rail";

// Standalone. No daemon, boot data, storage, transport, login routes or app worker.
const state = new URLSearchParams(location.search).get("state") ?? "good";

function Preview() {
  const pool = useResource(examples);
  const example = Object.hasOwn(pool, state) ? pool[state] : pool.good;
  return (
    <div data-frame className="flex h-dvh flex-col overflow-hidden">
      <header className="flex h-12 shrink-0 items-center gap-3 border-b bg-card px-4 text-sm">
        <h1 className="font-medium">Accounts</h1>
        <span className="ml-auto text-xs text-muted-foreground">Sample data</span>
        <select
          aria-label="Example"
          className="h-8 rounded-md border bg-background px-2 text-xs"
          defaultValue={state}
          onChange={(event) => location.assign("/accounts?state=" + event.target.value)}
        >
          {Object.entries(states).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
      </header>
      <div className="flex min-h-0 flex-1">
        <Rail />
        {state === "loading" || state === "failed" || !example ? (
          <ReadState failed={state === "failed"} />
        ) : (
          <OnePlace snapshot={example} demo />
        )}
      </div>
      <PhonePlaces />
    </div>
  );
}

const root = createRootRoute();
const home = createRoute({ getParentRoute: () => root, path: "/accounts", component: Preview });
const account = createRoute({ getParentRoute: () => home, path: "$login", component: () => null });

const other = createRoute({
  getParentRoute: () => root,
  path: "$",
  beforeLoad: () => {
    throw redirect({ to: "/accounts", replace: true });
  },
});

const router = createRouter({ routeTree: root.addChildren([home.addChildren([account]), other]) });
const app = document.getElementById("app");

if (app) {
  createRoot(app).render(
    <ScopeProvider scope={createScope()}>
      <RouterProvider router={router} />
    </ScopeProvider>,
  );
}
