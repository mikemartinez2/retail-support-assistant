import { Approvals } from "./approvals.tsx";

/**
 * The staff side of the assistant.
 *
 * Deliberately a different URL rather than a panel inside the chat. The
 * customer surface and the staff surface share a database and nothing else,
 * and keeping them apart means there is no code path where a customer's
 * session renders an approve button that the API then has to reject.
 *
 * The page itself holds no authorisation logic, because a page that decided
 * who may approve would be a second place to get it wrong. It renders a
 * client component that asks `/api/approvals`, and that route decides. If
 * the caller is not staff the fetch comes back 403 and the screen says so.
 */
export const metadata = {
  title: "Refund approvals",
};

export default function ApprovalsPage() {
  return <Approvals />;
}
