import { EMPTY_PHRASE } from "@/lib/displayMoney";

/** One empty figure: grey “Not on file”, with an optional next step. */
export default function EmptyValue({ hint }: { hint?: string }) {
  return (
    <span className="empty-value">
      {EMPTY_PHRASE}
      {hint ? <small>{hint}</small> : null}
    </span>
  );
}
