import { createScope } from "@tinkered/core";
import { ScopeProvider } from "@tinkered/react";
import { createRoot } from "react-dom/client";

import "./style.css";
import { examples } from "@/paseo/one-fixtures";
import { OnePlace } from "@/paseo/one-place";

// One static document. No router, app boot data, daemon or login links.
const state = new URLSearchParams(location.search).get("state") ?? "good";
if (location.pathname !== "/accounts")
  history.replaceState(null, "", "/accounts" + location.search);
const example = Object.hasOwn(examples, state) ? examples[state] : examples.good;
const app = document.getElementById("app");
if (app && example) {
  createRoot(app).render(
    <ScopeProvider scope={createScope()}>
      <div className="flex h-dvh flex-col">
        <OnePlace
          snapshot={example}
          selector={
            <select
              aria-label="Example"
              className="h-8 rounded-md border bg-card px-2 text-xs"
              defaultValue={state}
              onChange={(event) => location.assign("/accounts?state=" + event.target.value)}
            >
              {Object.entries(examples).map(([key, value]) => (
                <option value={key} key={key}>
                  {value.label}
                </option>
              ))}
            </select>
          }
        />
      </div>
    </ScopeProvider>,
  );
}
