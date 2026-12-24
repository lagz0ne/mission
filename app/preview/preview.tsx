import { createScope } from "@tinkered/core";
import { ScopeProvider } from "@tinkered/react";
import { createRoot } from "react-dom/client";

import "./style.css";
import { examples } from "@/paseo/one-fixtures";
import { OnePlace } from "@/paseo/one-place";

// One static document. No router, app boot data, daemon or login links.
const state = new URLSearchParams(location.search).get("state") ?? "good";

if (location.pathname !== "/accounts") {
  history.replaceState(null, "", "/accounts" + location.search);
}

const example = Object.hasOwn(examples, state) ? examples[state] : examples.good;
const app = document.getElementById("app");

if (app && example) {
  createRoot(app).render(
    <ScopeProvider scope={createScope()}>
      <div className="flex h-dvh flex-col">
        <OnePlace
          snapshot={example}
          selector={
            <nav aria-label="Examples" className="flex items-center gap-3">
              {Object.entries(examples).map(([key, value]) => (
                <a
                  key={key}
                  href={"/accounts?state=" + key}
                  aria-current={example === value ? "page" : undefined}
                  className="flex min-h-11 items-center whitespace-nowrap aria-[current=page]:text-foreground aria-[current=page]:underline underline-offset-4"
                >
                  {value.label}
                </a>
              ))}
            </nav>
          }
        />
      </div>
    </ScopeProvider>,
  );
}
