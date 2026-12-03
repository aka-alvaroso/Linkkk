'use client';

import { useAuth } from "@/app/hooks";
import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { csrfService } from "@/app/services/api/csrfService";
import Loader from "./ui/Loader/Loader";

// Pages that must ship their content in the server HTML (SEO landings). They
// need nothing from the session, so they must not wait behind the loader:
// otherwise crawlers and link previews only ever see "Loading data...".
const RENDER_WITHOUT_WAITING = ["/qr-dinamico-gratis", "/free-dynamic-qr-code"];

export default function SessionProvider({ children }: { children: React.ReactNode }) {
  const { checkSession, isLoading, sessionChecked } = useAuth();
  const [csrfInitialized, setCsrfInitialized] = useState(false);
  const pathname = usePathname();
  const renderWithoutWaiting = RENDER_WITHOUT_WAITING.includes(pathname);

  useEffect(() => {
    // IMPORTANT: Initialize CSRF token FIRST, then check session
    // This prevents race conditions where requests are made before CSRF token is ready
    const initialize = async () => {
      try {
        await csrfService.getToken();
      } catch (error) {
        console.error('Failed to initialize CSRF token:', error);
      } finally {
        // Always mark as initialized, even if it fails
        setCsrfInitialized(true);
        checkSession();
      }
    };

    initialize();
  }, [checkSession]);

  // Wait for CSRF initialization AND session check
  if (!renderWithoutWaiting && (!csrfInitialized || (isLoading && !sessionChecked))) {
    return (
      <div className="flex flex-col justify-center items-center h-screen bg-gradient-to-br from-primary/10 to-secondary/10">
        <Loader size="xl" />
        <p className="font-black italic">Loading data...</p>
      </div>
    );
  }

  return <>{children}</>;
}
