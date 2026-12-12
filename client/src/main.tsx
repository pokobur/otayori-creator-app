import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { AuthGate } from "./AuthGate";
import { BillingGate } from "./BillingGate";
import { spaceQueryClient } from "./sdk";
import "./theme.css";

const rootEl = document.querySelector<HTMLElement>("[data-generated-space-root]");
if (!rootEl) {
  throw new Error("missing generated space root element");
}

createRoot(rootEl).render(
  <StrictMode>
    <QueryClientProvider client={spaceQueryClient}>
      <div className="hatch-space-root" data-hatch-space-root>
        <AuthGate>
          {(user, onLogout) => (
            <BillingGate
              userUid={user.uid}
              userEmail={user.email ?? ""}
              onLogout={onLogout}
            >
              {(billing, billingActions) => (
                <App
                  userEmail={user.email ?? ""}
                  onLogout={onLogout}
                  billing={billing}
                  billingActions={billingActions}
                />
              )}
            </BillingGate>
          )}
        </AuthGate>
      </div>
    </QueryClientProvider>
  </StrictMode>,
);
