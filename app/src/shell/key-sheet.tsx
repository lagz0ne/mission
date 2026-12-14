import { useData, useResource, useRun } from "@tinkered/react";

import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";

import { KeyCaps, keymap, keys } from "./keys";
import { keySheet, setKeySheet } from "./state";

/** Every key, each with its name (?, as GitHub's and Linear's): the table in src/shell/keys.tsx. Escape shuts it. */
export function KeySheet() {
  const open = useData(keySheet);
  const set = useRun(setKeySheet);
  const all = useResource(keys);

  return (
    <Dialog open={open} onOpenChange={(next) => set.run({ input: next })}>
      <DialogContent aria-label="Keys" className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Keys</DialogTitle>
        </DialogHeader>
        <ul className="flex flex-col">
          {all.names.map((name) => (
            <li key={name} className="flex items-center justify-between gap-4 border-b py-2 text-sm last:border-b-0">
              {keymap[name].label}
              <KeyCaps name={name} />
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
