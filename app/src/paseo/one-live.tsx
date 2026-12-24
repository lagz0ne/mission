import { useData } from "@tinkered/react";

import { loginBook } from "./account-logins";
import { ReadAccounts } from "./one-read";

export function OneLive() {
  const book = useData(loginBook);
  if (book.kind === "loading") return <p className="p-5">Loading accounts…</p>;
  if (book.kind === "failed") return <p className="p-5">Couldn’t read accounts.</p>;
  return <ReadAccounts book={book} />;
}
