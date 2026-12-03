import type { Metadata } from "next";
import QrLanding, { type QrLandingCopy } from "@/app/components/Landing/QrLanding";

const URL_ES = "https://linkkk.dev/qr-dinamico-gratis";
const URL_EN = "https://linkkk.dev/free-dynamic-qr-code";

const TITLE = "QR dinámico gratis que no caduca | Linkkk";
const DESCRIPTION =
  "Crea un QR dinámico gratis que no caduca: cambia el destino sin reimprimir, mide los escaneos y descárgalo en PNG o SVG. Gratis con una cuenta, sin tarjeta.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: {
    canonical: URL_ES,
    languages: { es: URL_ES, en: URL_EN, "x-default": URL_EN },
  },
  openGraph: {
    title: TITLE,
    description: DESCRIPTION,
    url: URL_ES,
    siteName: "Linkkk",
    locale: "es_ES",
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
  lang: "es",
  altLang: { href: "/free-dynamic-qr-code", label: "English" },
  login: "Iniciar sesión",
  register: "Crear cuenta",
  h1: "QR dinámico gratis que no caduca",
  subtitle: "Crea un QR que puedes cambiar sin volver a imprimir. Gratis con una cuenta, sin tarjeta.",
  cta: "Crear mi QR gratis",
  compareTitle: "¿Estático o dinámico?",
  staticTitle: "Estático",
  staticText: "Lleva tu enlace dentro. No caduca nunca, pero no puedes cambiarlo.",
  dynamicTitle: "Dinámico",
  dynamicText:
    "Apunta a una redirección. Puedes cambiar el destino cuando quieras y ver cuántas veces se escanea. Pero si la herramienta apaga esa redirección, tus QR impresos dejan de funcionar.",
  expireTitle: "Por qué algunos QR «gratis» caducan",
  expireText:
    "La redirección es de la herramienta, no tuya. Cuando termina la prueba, la apagan.",
  checkIntro: "Antes de imprimir nada, compruébalo en un minuto:",
  checkSteps: [
    "Crea el QR y escanéalo.",
    "Cambia el destino y vuelve a escanear.",
    "Averigua qué pasa con tus códigos si dejas de pagar.",
  ],
  includesTitle: "Qué incluye Linkkk gratis",
  includes: [
    "Hasta 50 enlaces, cada uno con su QR dinámico.",
    "Cambiar el destino cuando quieras, sin reimprimir.",
    "Estadísticas de escaneos de los últimos 30 días.",
    "Reglas por país, dispositivo o fecha (hasta 3 por enlace).",
    "Descarga en PNG y en SVG, listo para imprenta.",
    "Tu logo y tus colores.",
  ],
  fineTitle: "Letra pequeña, sin sorpresas",
  fineText:
    "Los QR creados sin cuenta caducan a los 7 días. Con una cuenta gratuita no caducan. Y si algún día pasas a PRO y lo cancelas, tus enlaces siguen funcionando.",
  footer: { privacy: "Política de privacidad", terms: "Términos del servicio" },
};

export default function Page() {
  return <QrLanding copy={copy} />;
}
