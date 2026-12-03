import Link from "next/link";
import { TbArrowRight, TbCheck } from "react-icons/tb";

export interface QrLandingCopy {
  lang: "es" | "en";
  altLang: { href: string; label: string };
  login: string;
  register: string;
  h1: string;
  subtitle: string;
  cta: string;
  compareTitle: string;
  staticTitle: string;
  staticText: string;
  dynamicTitle: string;
  dynamicText: string;
  expireTitle: string;
  expireText: string;
  checkIntro: string;
  checkSteps: string[];
  includesTitle: string;
  includes: string[];
  fineTitle: string;
  fineText: string;
  footer: { privacy: string; terms: string };
}

const buttonClass =
  "inline-flex items-center justify-center gap-2 px-6 py-3 rounded-2xl bg-primary text-dark font-black " +
  "border-2 border-dark shadow-[4px_4px_0_var(--color-dark)] transition-all duration-150 " +
  "hover:translate-x-[2px] hover:translate-y-[2px] hover:shadow-[2px_2px_0_var(--color-dark)]";

const cardClass = "rounded-2xl border-2 border-dark bg-white p-5 md:p-6 shadow-[4px_4px_0_var(--color-dark)]";

/**
 * Landing aimed at the search "free dynamic QR code that doesn't expire".
 * Server component on purpose: plain HTML for crawlers, no client JS needed.
 * Every claim here must stay true (see the plan limits and the 7 day guest rule).
 */
export default function QrLanding({ copy }: { copy: QrLandingCopy }) {
  return (
    <main lang={copy.lang} className="min-h-screen bg-light text-dark">
      <header className="max-w-4xl mx-auto px-4 md:px-8 py-5 flex items-center justify-between gap-4">
        <Link href="/" aria-label="Linkkk">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/linkkk-logo-noBg.svg" alt="Linkkk" className="h-7 w-auto" />
        </Link>
        <nav className="flex items-center gap-4 text-sm font-bold">
          <Link href={copy.altLang.href} hrefLang={copy.lang === "es" ? "en" : "es"} className="text-dark/70 hover:text-dark">
            {copy.altLang.label}
          </Link>
          <Link href="/auth/login" className="text-dark/70 hover:text-dark">
            {copy.login}
          </Link>
          <Link href="/auth/register" className="px-4 py-2 rounded-xl bg-dark text-light">
            {copy.register}
          </Link>
        </nav>
      </header>

      <div className="max-w-4xl mx-auto px-4 md:px-8 pb-20">
        {/* Hero */}
        <section className="text-center pt-8 md:pt-14 pb-12 md:pb-16">
          <h1 className="text-4xl md:text-6xl font-black italic leading-tight mb-4">{copy.h1}</h1>
          <p className="text-dark/70 text-lg md:text-xl max-w-2xl mx-auto mb-8">{copy.subtitle}</p>
          <Link href="/auth/register" className={buttonClass}>
            {copy.cta}
            <TbArrowRight size={20} aria-hidden="true" />
          </Link>
        </section>

        {/* Static vs dynamic */}
        <section className="mb-14">
          <h2 className="text-2xl md:text-3xl font-black italic mb-6">{copy.compareTitle}</h2>
          <div className="grid gap-5 md:grid-cols-2">
            <div className={cardClass}>
              <h3 className="text-xl font-black mb-2">{copy.staticTitle}</h3>
              <p className="text-dark/80">{copy.staticText}</p>
            </div>
            <div className={cardClass}>
              <h3 className="text-xl font-black mb-2">{copy.dynamicTitle}</h3>
              <p className="text-dark/80">{copy.dynamicText}</p>
            </div>
          </div>
        </section>

        {/* Why they expire + how to check */}
        <section className="mb-14">
          <h2 className="text-2xl md:text-3xl font-black italic mb-4">{copy.expireTitle}</h2>
          <p className="text-dark/80 mb-5">{copy.expireText}</p>
          <p className="font-bold mb-3">{copy.checkIntro}</p>
          <ol className="list-decimal pl-6 space-y-2 text-dark/80">
            {copy.checkSteps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
        </section>

        {/* What is included */}
        <section className="mb-14">
          <h2 className="text-2xl md:text-3xl font-black italic mb-6">{copy.includesTitle}</h2>
          <ul className={`${cardClass} space-y-3`}>
            {copy.includes.map((item) => (
              <li key={item} className="flex items-start gap-3">
                <TbCheck size={22} className="shrink-0 text-dark mt-0.5" aria-hidden="true" />
                <span>{item}</span>
              </li>
            ))}
          </ul>
        </section>

        {/* Fine print */}
        <section className="mb-12">
          <div className="rounded-2xl border-2 border-dark bg-primary/20 p-5 md:p-6">
            <h2 className="text-xl font-black mb-2">{copy.fineTitle}</h2>
            <p className="text-dark/90">{copy.fineText}</p>
          </div>
        </section>

        <div className="text-center">
          <Link href="/auth/register" className={buttonClass}>
            {copy.cta}
            <TbArrowRight size={20} aria-hidden="true" />
          </Link>
        </div>
      </div>

      <footer className="border-t border-dark/10 py-6 text-center text-sm text-dark/60 flex justify-center gap-6">
        <Link href="/legal/privacy-policy" className="hover:text-dark">
          {copy.footer.privacy}
        </Link>
        <Link href="/legal/terms-of-service" className="hover:text-dark">
          {copy.footer.terms}
        </Link>
      </footer>
    </main>
  );
}
