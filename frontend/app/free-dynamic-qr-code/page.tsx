import type { Metadata } from "next";
import QrLanding, { type QrLandingCopy } from "@/app/components/Landing/QrLanding";

const URL_ES = "https://linkkk.dev/qr-dinamico-gratis";
const URL_EN = "https://linkkk.dev/free-dynamic-qr-code";

const TITLE = "Free dynamic QR code that doesn't expire | Linkkk";
const DESCRIPTION =
  "Create a free dynamic QR code that doesn't expire: change the destination without reprinting, track scans and download it as PNG or SVG. Free with an account, no card.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: {
    canonical: URL_EN,
    languages: { es: URL_ES, en: URL_EN, "x-default": URL_EN },
  },
  openGraph: {
    title: TITLE,
    description: DESCRIPTION,
    url: URL_EN,
    siteName: "Linkkk",
    locale: "en_US",
    type: "website",
    images: [{ url: "https://linkkk.dev/og-image.png", width: 1200, height: 630, alt: TITLE }],
  },
  twitter: {
    card: "summary_large_image",
    title: TITLE,
    description: DESCRIPTION,
    images: ["https://linkkk.dev/og-image.png"],
  },
};

const copy: QrLandingCopy = {
  lang: "en",
  altLang: { href: "/qr-dinamico-gratis", label: "Español" },
  login: "Log in",
  register: "Sign up",
  h1: "Free dynamic QR code that doesn't expire",
  subtitle: "Create a QR code you can change without reprinting. Free with an account, no card.",
  cta: "Create my free QR code",
  compareTitle: "Static or dynamic?",
  staticTitle: "Static",
  staticText: "It holds your link directly. It never expires, but you can't change it.",
  dynamicTitle: "Dynamic",
  dynamicText:
    "It points to a redirect. You can change the destination whenever you want and see how many times it's scanned. But if the tool switches that redirect off, your printed codes stop working.",
  expireTitle: "Why some \"free\" QR codes expire",
  expireText:
    "The redirect belongs to the tool, not to you. When the trial ends, they switch it off.",
  checkIntro: "Before you print anything, check it in one minute:",
  checkSteps: [
    "Create the QR code and scan it.",
    "Change the destination and scan again.",
    "Find out what happens to your codes if you stop paying.",
  ],
  includesTitle: "What Linkkk includes for free",
  includes: [
    "Up to 50 links, each with its own dynamic QR code.",
    "Change the destination whenever you want, no reprinting.",
    "Scan statistics for the last 30 days.",
    "Rules by country, device or date (up to 3 per link).",
    "Download as PNG or SVG, print-ready.",
    "Your logo and your colors.",
  ],
  fineTitle: "Fine print, no surprises",
  fineText:
    "QR codes created without an account expire after 7 days. With a free account they don't. And if you ever upgrade to PRO and then cancel, your links keep working.",
  footer: { privacy: "Privacy policy", terms: "Terms of service" },
};

export default function Page() {
  return <QrLanding copy={copy} />;
}
