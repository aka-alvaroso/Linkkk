"use client";

import { useLanguage } from "@/app/hooks/useLanguage";

export default function PrivacyPolicy() {
    const { currentLocale } = useLanguage();

    if (currentLocale === 'es') {
        return (
            <div className="prose prose-lg max-w-none text-dark">
                <h1 className="text-4xl md:text-5xl font-black italic mb-8">Política de Privacidad</h1>

                <div className="bg-light border-l-4 border-dark/20 p-4 mb-8 rounded-r-xl">
                    <p className="font-bold italic m-0 text-dark/80">
                        Última actualización: 27/11/2026
                    </p>
                </div>

                <h2 className="text-2xl font-black italic mt-12 mb-6 flex items-baseline gap-3">
                    <span className="text-4xl text-dark/20">01</span>
                    Responsable del Tratamiento
                </h2>
                <div className="mb-8">
                    <p className="mb-4">
                        El responsable del tratamiento de sus datos personales es:
                    </p>
                    <div className="bg-white p-6 rounded-2xl border-2 border-dark shadow-[4px_4px_0_var(--color-dark)]">
                        <ul className="list-none pl-0 space-y-2 m-0">
                            <li><strong>Titular:</strong> Álvaro Barbero Roldán (en adelante, &quot;el Titular&quot;)</li>
                            <li><strong>Domicilio:</strong> Córdoba, España</li>
                            <li><strong>Email de contacto:</strong> <a href="mailto:help@linkkk.dev" className="font-bold hover:text-primary transition-colors">help@linkkk.dev</a></li>
                        </ul>
                    </div>
                </div>

                <h2 className="text-2xl font-black italic mt-12 mb-6 flex items-baseline gap-3">
                    <span className="text-4xl text-dark/20">02</span>
                    Datos que recopilamos
                </h2>
                <p className="mb-4">En Linkkk recopilamos los siguientes tipos de datos para garantizar el funcionamiento del servicio:</p>
                <ul className="list-none space-y-4 pl-0">
                    <li className="bg-white p-4 rounded-xl border border-dark/20">
                        <strong className="text-dark text-lg block mb-1">Datos de Usuario</strong>
                        Si te registras o apuntas a la lista de espera, recopilamos tu dirección de correo electrónico, nombre de usuario y contraseña (cifrada).
                    </li>
                    <li className="bg-white p-4 rounded-xl border border-dark/20">
                        <strong className="text-dark text-lg block mb-1">Datos de Cookies y Sesión</strong>
                        Utilizamos cookies técnicas para mantener tu sesión y preferencias (como el idioma).
                    </li>
                    <li className="bg-white p-4 rounded-xl border border-dark/20">
                        <strong className="text-dark text-lg block mb-1">Datos de Acceso a Enlaces</strong>
                        <p className="mb-2">Cuando un usuario visita un enlace corto creado en Linkkk, recopilamos automáticamente:</p>
                        <ul className="list-disc pl-5 space-y-1 text-dark/80 bg-light p-3 rounded-lg">
                            <li>Dirección IP (para geolocalización, detección de abuso y evaluación de reglas de condición IP).</li>
                            <li>Tipo de dispositivo y navegador (User Agent).</li>
                            <li>País de origen.</li>
                            <li>Detección de VPN o Bots.</li>
                        </ul>
                        <p className="text-sm mt-3 italic text-dark/70">
                            Estos datos son estrictamente necesarios para proporcionar las analíticas avanzadas y las reglas de redirección, que son la funcionalidad principal del servicio.
                            Las direcciones IP se muestran de forma anonimizada (último octeto enmascarado) a los creadores de los enlaces en el panel de analíticas.
                        </p>
                        <p className="text-sm mt-3 italic text-dark/70">
                            Cuando una regla del enlace impide el acceso, guardamos un registro reducido del intento: fecha, país, dirección IP recortada, nombre del navegador, si se llegó por QR o por enlace, indicios de VPN o de tráfico automatizado y el motivo del bloqueo. Solo lo ve el creador del enlace. Se elimina a los 30 días en las cuentas gratuitas, junto con el enlace en los de invitados, y se conserva mientras exista el enlace en las cuentas PRO.
                        </p>
                    </li>
                </ul>

                <h2 className="text-2xl font-black italic mt-12 mb-6 flex items-baseline gap-3">
                    <span className="text-4xl text-dark/20">03</span>
                    Finalidad del tratamiento
                </h2>
                <p>Tratamos sus datos para las siguientes finalidades esenciales:</p>
                <div className="grid md:grid-cols-2 gap-4 mt-4">
                    <div className="bg-white p-4 rounded-xl border border-dark/10 shadow-sm hover:border-dark/30 transition-colors">
                        <span className="font-bold block mb-1">Servicio Principal</span>
                        Proporcionar el servicio de acortamiento y gestión de enlaces.
                    </div>
                    <div className="bg-white p-4 rounded-xl border border-dark/10 shadow-sm hover:border-dark/30 transition-colors">
                        <span className="font-bold block mb-1">Reglas Lógicas</span>
                        Ejecutar las reglas condicionales configuradas (ej. bloquear bots, redirección por país).
                    </div>
                    <div className="bg-white p-4 rounded-xl border border-dark/10 shadow-sm hover:border-dark/30 transition-colors">
                        <span className="font-bold block mb-1">Analíticas</span>
                        Mostrar estadísticas agregadas y anónimas a los creadores de los enlaces.
                    </div>
                    <div className="bg-white p-4 rounded-xl border border-dark/10 shadow-sm hover:border-dark/30 transition-colors">
                        <span className="font-bold block mb-1">Seguridad</span>
                        Garantizar la seguridad de la plataforma y prevenir abusos (spam, phishing).
                    </div>
                    <div className="bg-white p-4 rounded-xl border border-dark/10 shadow-sm hover:border-dark/30 transition-colors">
                        <span className="font-bold block mb-1">Gestión de Pagos</span>
                        Procesar pagos de suscripciones PRO a través de nuestro procesador de pagos Stripe.
                    </div>
                    <div className="bg-white p-4 rounded-xl border border-dark/10 shadow-sm hover:border-dark/30 transition-colors">
                        <span className="font-bold block mb-1">Obligaciones Legales</span>
                        Cumplir con obligaciones fiscales y contables (retención de facturas y datos de transacciones).
                    </div>
                </div>

                <h2 className="text-2xl font-black italic mt-12 mb-6 flex items-baseline gap-3">
                    <span className="text-4xl text-dark/20">04</span>
                    Procesamiento de Pagos (Stripe)
                </h2>
                <div className="bg-white p-6 rounded-2xl border-2 border-primary/20 mb-8">
                    <p className="mb-3">
                        Para el procesamiento de pagos de suscripciones PRO, utilizamos <strong>Stripe</strong>, un procesador de pagos de terceros.
                    </p>
                    <p className="mb-3 text-dark/80">
                        <strong>Datos compartidos con Stripe:</strong> nombre, dirección de correo electrónico, información de facturación y datos de la tarjeta de pago.
                    </p>
                    <p className="text-sm italic text-dark/70 bg-light p-3 rounded-lg m-0">
                        <strong>Importante:</strong> Linkkk <strong>NO almacena</strong> los datos de su tarjeta de crédito/débito. Estos son procesados directamente por Stripe de forma segura y cifrada. Stripe cumple con el estándar PCI DSS.
                    </p>
                </div>
                <p className="mb-2">
                    Stripe puede transferir sus datos a Estados Unidos. Stripe está certificado bajo el <strong>Data Privacy Framework</strong> (DPF) de la UE-EE.UU., garantizando protecciones adecuadas.
                </p>
                <p className="text-sm mb-6">
                    Puede consultar la política de privacidad de Stripe en: <a href="https://stripe.com/privacy" target="_blank" rel="noopener noreferrer" className="underline decoration-2 decoration-primary hover:text-primary">stripe.com/privacy</a>
                </p>

                <h2 className="text-2xl font-black italic mt-12 mb-6 flex items-baseline gap-3">
                    <span className="text-4xl text-dark/20">05</span>
                    Servicios de Terceros
                </h2>
                <div className="space-y-4">
                    <div className="bg-white p-6 rounded-2xl border-2 border-dark/20">
                        <p className="font-bold mb-2">Geolocalización y detección de VPN (ipquery.io)</p>
                        <p className="text-sm text-dark/70 m-0">
                            Para determinar el país de origen y detectar conexiones VPN/proxy de los visitantes de enlaces, enviamos la dirección IP a la API de <strong>ipquery.io</strong>. Este servicio solo recibe la IP y devuelve datos de geolocalización y detección. No compartimos ningún otro dato personal con este proveedor.
                        </p>
                    </div>
                    <div className="bg-white p-6 rounded-2xl border-2 border-dark/20">
                        <p className="font-bold mb-2">Protección contra phishing y malware (Google Safe Browsing)</p>
                        <p className="mb-2">
                            Para proteger a quienes visitan los enlaces, comprobamos las URLs de destino con <strong>Google Safe Browsing</strong>, de Google LLC, al crear o editar un enlace y al redirigir a sus visitantes. Si un destino está marcado como phishing o malware, no se puede acortar y sus visitas no se redirigen.
                        </p>
                        <p className="text-sm text-dark/70 m-0">
                            Google solo recibe la URL de destino. No le enviamos datos de su cuenta ni de los visitantes, como su dirección IP. Le recomendamos no incluir datos personales en las URLs que acorte. Google puede tratar estos datos en Estados Unidos y está certificado bajo el <strong>Data Privacy Framework</strong> (DPF) de la UE-EE.UU. Política de privacidad de Google: <a href="https://policies.google.com/privacy" target="_blank" rel="noopener noreferrer" className="underline decoration-2 decoration-primary hover:text-primary">policies.google.com/privacy</a>
                        </p>
                    </div>
                    <div className="bg-white p-6 rounded-2xl border-2 border-dark/20">
                        <p className="font-bold mb-2">Alojamiento (OVH)</p>
                        <p className="mb-2">
                            Nuestros servidores están alojados en <strong>OVH</strong>, en centros de datos ubicados en <strong>Canadá</strong>.
                        </p>
                        <p className="text-sm text-dark/70 m-0">
                            Canadá cuenta con una <strong>decisión de adecuación</strong> de la Comisión Europea, lo que garantiza un nivel de protección de datos equivalente al estándar europeo (GDPR).
                        </p>
                    </div>
                </div>

                <h2 className="text-2xl font-black italic mt-12 mb-6 flex items-baseline gap-3">
                    <span className="text-4xl text-dark/20">06</span>
                    Retención de Datos
                </h2>
                <div className="bg-light p-6 rounded-2xl border-l-4 border-warning/50">
                    <p className="mb-3">
                        <strong>Cuentas de usuario:</strong> Los datos se conservan mientras su cuenta esté activa. Puede eliminar su cuenta en cualquier momento desde la configuración.
                    </p>
                    <p className="mb-3">
                        <strong>Sesiones de invitado:</strong> Se eliminan automáticamente después de 7 días de inactividad.
                    </p>
                    <p className="mb-3">
                        <strong>Datos de suscripción y facturación:</strong> Se conservan durante el período legalmente requerido para cumplir obligaciones fiscales y contables (generalmente 6-10 años según la legislación española).
                    </p>
                    <p className="m-0">
                        <strong>Analíticas de enlaces:</strong> Los datos de acceso se anonimizarán tras 12 meses desde su recopilación.
                    </p>
                </div>

                <h2 className="text-2xl font-black italic mt-12 mb-6 flex items-baseline gap-3">
                    <span className="text-4xl text-dark/20">07</span>
                    Sus Derechos
                </h2>
                <p className="mb-6">
                    Como usuario, tiene derecho a acceder, rectificar, suprimir sus datos, limitar su tratamiento u oponerse al mismo.
                </p>
                <p>
                    Para ejercer estos derechos, contáctenos en <a href="mailto:help@linkkk.dev" className="font-bold underline decoration-2 decoration-primary underline-offset-2 hover:text-primary transition-colors">help@linkkk.dev</a>.
                </p>
            </div>
        );
    }

    // English Version (Default)
    return (
        <div className="prose prose-lg max-w-none text-dark">
            <h1 className="text-4xl md:text-5xl font-black italic mb-8">Privacy Policy</h1>

            <div className="bg-light border-l-4 border-dark/20 p-4 mb-8 rounded-r-xl">
                <p className="font-bold italic m-0 text-dark/80">
                    Last updated: November 27, 2026
                </p>
            </div>

            <h2 className="text-2xl font-black italic mt-12 mb-6 flex items-baseline gap-3">
                <span className="text-4xl text-dark/20">01</span>
                Data Controller
            </h2>
            <div className="mb-8">
                <p className="mb-4">
                    The data controller responsible for your personal information is:
                </p>
                <div className="bg-white p-6 rounded-2xl border-2 border-dark shadow-[4px_4px_0_var(--color-dark)]">
                    <ul className="list-none pl-0 space-y-2 m-0">
                        <li><strong>Owner:</strong> Álvaro Barbero Roldán (hereinafter, &quot;the Owner&quot;)</li>
                        <li><strong>Location:</strong> Córdoba, Spain</li>
                        <li><strong>Contact Email:</strong> <a href="mailto:help@linkkk.dev" className="font-bold hover:text-primary transition-colors">help@linkkk.dev</a></li>
                    </ul>
                </div>
            </div>

            <h2 className="text-2xl font-black italic mt-12 mb-6 flex items-baseline gap-3">
                <span className="text-4xl text-dark/20">02</span>
                Data We Collect
            </h2>
            <p className="mb-4">At Linkkk, we collect the following types of data to ensure service functionality:</p>
            <ul className="list-none space-y-4 pl-0">
                <li className="bg-white p-4 rounded-xl border border-dark/20">
                    <strong className="text-dark text-lg block mb-1">User Data</strong>
                    If you register, we collect your email address, username, and password (hashed).
                </li>
                <li className="bg-white p-4 rounded-xl border border-dark/20">
                    <strong className="text-dark text-lg block mb-1">Cookies & Session Data</strong>
                    We use technical cookies to maintain your session and preferences (such as language).
                </li>
                <li className="bg-white p-4 rounded-xl border border-dark/20">
                    <strong className="text-dark text-lg block mb-1">Link Access Data</strong>
                    <p className="mb-2">When a user visits a short link created on Linkkk, we automatically collect:</p>
                    <ul className="list-disc pl-5 space-y-1 text-dark/80 bg-light p-3 rounded-lg">
                        <li>IP Address (for geolocation, abuse detection, and IP-based rule conditions).</li>
                        <li>Device type and browser (User Agent).</li>
                        <li>Country of origin.</li>
                        <li>VPN or Bot detection status.</li>
                    </ul>
                    <p className="text-sm mt-3 italic text-dark/70">
                        These data are strictly necessary to provide advanced analytics and redirection rules, which are the core functionality of the service.
                        IP addresses are shown in anonymized form (last octet masked) to link creators in the analytics panel.
                    </p>
                    <p className="text-sm mt-3 italic text-dark/70">
                        When a link rule prevents access, we keep a reduced record of the attempt: date, country, shortened IP address, browser name, whether it came from a QR code or a link, signs of VPN or automated traffic, and the reason for the block. Only the creator of the link can see it. It is deleted after 30 days for free accounts, together with the link for guest links, and kept for as long as the link exists for PRO accounts.
                    </p>
                </li>
            </ul>

            <h2 className="text-2xl font-black italic mt-12 mb-6 flex items-baseline gap-3">
                <span className="text-4xl text-dark/20">03</span>
                Purpose of Processing
            </h2>
            <p>We process your data for the following essential purposes:</p>
            <div className="grid md:grid-cols-2 gap-4 mt-4">
                <div className="bg-white p-4 rounded-xl border border-dark/10 shadow-sm hover:border-dark/30 transition-colors">
                    <span className="font-bold block mb-1">Core Service</span>
                    To provide link shortening and management services.
                </div>
                <div className="bg-white p-4 rounded-xl border border-dark/10 shadow-sm hover:border-dark/30 transition-colors">
                    <span className="font-bold block mb-1">Logic Rules</span>
                    To execute conditional rules configured by users (e.g., block bots, redirect by country).
                </div>
                <div className="bg-white p-4 rounded-xl border border-dark/10 shadow-sm hover:border-dark/30 transition-colors">
                    <span className="font-bold block mb-1">Analytics</span>
                    To display aggregated, anonymous statistics to link creators.
                </div>
                <div className="bg-white p-4 rounded-xl border border-dark/10 shadow-sm hover:border-dark/30 transition-colors">
                    <span className="font-bold block mb-1">Security</span>
                    To ensure platform security and prevent abuse (spam, phishing).
                </div>
                <div className="bg-white p-4 rounded-xl border border-dark/10 shadow-sm hover:border-dark/30 transition-colors">
                    <span className="font-bold block mb-1">Payment Processing</span>
                    To process PRO subscription payments through our payment processor Stripe.
                </div>
                <div className="bg-white p-4 rounded-xl border border-dark/10 shadow-sm hover:border-dark/30 transition-colors">
                    <span className="font-bold block mb-1">Legal Obligations</span>
                    To comply with tax and accounting obligations (retention of invoices and transaction data).
                </div>
            </div>

            <h2 className="text-2xl font-black italic mt-12 mb-6 flex items-baseline gap-3">
                <span className="text-4xl text-dark/20">04</span>
                Payment Processing (Stripe)
            </h2>
            <div className="bg-white p-6 rounded-2xl border-2 border-primary/20 mb-8">
                <p className="mb-3">
                    For processing PRO subscription payments, we use <strong>Stripe</strong>, a third-party payment processor.
                </p>
                <p className="mb-3 text-dark/80">
                    <strong>Data shared with Stripe:</strong> name, email address, billing information, and payment card data.
                </p>
                <p className="text-sm italic text-dark/70 bg-light p-3 rounded-lg m-0">
                    <strong>Important:</strong> Linkkk does <strong>NOT store</strong> your credit/debit card data. These are processed directly by Stripe in a secure and encrypted manner. Stripe complies with PCI DSS standards.
                </p>
            </div>
            <p className="mb-2">
                Stripe may transfer your data to the United States. Stripe is certified under the <strong>EU-U.S. Data Privacy Framework</strong> (DPF), ensuring adequate protections.
            </p>
            <p className="text-sm mb-6">
                You can review Stripe&apos;s privacy policy at: <a href="https://stripe.com/privacy" target="_blank" rel="noopener noreferrer" className="underline decoration-2 decoration-primary hover:text-primary">stripe.com/privacy</a>
            </p>

            <h2 className="text-2xl font-black italic mt-12 mb-6 flex items-baseline gap-3">
                <span className="text-4xl text-dark/20">05</span>
                Third-Party Services
            </h2>
            <div className="space-y-4">
                <div className="bg-white p-6 rounded-2xl border-2 border-dark/20">
                    <p className="font-bold mb-2">Geolocation and VPN Detection (ipquery.io)</p>
                    <p className="text-sm text-dark/70 m-0">
                        To determine the country of origin and detect VPN/proxy connections from link visitors, we send the IP address to the <strong>ipquery.io</strong> API. This service only receives the IP and returns geolocation and detection data. We do not share any other personal data with this provider.
                    </p>
                </div>
                <div className="bg-white p-6 rounded-2xl border-2 border-dark/20">
                    <p className="font-bold mb-2">Phishing and Malware Protection (Google Safe Browsing)</p>
                    <p className="mb-2">
                        To protect link visitors, we check destination URLs with <strong>Google Safe Browsing</strong>, by Google LLC, when a link is created or edited and when its visitors are redirected. If a destination is flagged as phishing or malware, it cannot be shortened and its visits are not redirected.
                    </p>
                    <p className="text-sm text-dark/70 m-0">
                        Google only receives the destination URL. We do not send it your account data or visitor data such as IP addresses. We recommend not including personal data in the URLs you shorten. Google may process this data in the United States and is certified under the <strong>EU-U.S. Data Privacy Framework</strong> (DPF). Google&apos;s privacy policy: <a href="https://policies.google.com/privacy" target="_blank" rel="noopener noreferrer" className="underline decoration-2 decoration-primary hover:text-primary">policies.google.com/privacy</a>
                    </p>
                </div>
                <div className="bg-white p-6 rounded-2xl border-2 border-dark/20">
                    <p className="font-bold mb-2">Hosting (OVH)</p>
                    <p className="mb-2">
                        Our servers are hosted by <strong>OVH</strong>, in data centers located in <strong>Canada</strong>.
                    </p>
                    <p className="text-sm text-dark/70 m-0">
                        Canada has an <strong>adequacy decision</strong> from the European Commission, ensuring a level of data protection equivalent to European standards (GDPR).
                    </p>
                </div>
            </div>

            <h2 className="text-2xl font-black italic mt-12 mb-6 flex items-baseline gap-3">
                <span className="text-4xl text-dark/20">06</span>
                Data Retention
            </h2>
            <div className="bg-light p-6 rounded-2xl border-l-4 border-warning/50">
                <p className="mb-3">
                    <strong>User accounts:</strong> Data is retained while your account is active. You can delete your account at any time from settings.
                </p>
                <p className="mb-3">
                    <strong>Guest sessions:</strong> Automatically deleted after 7 days of inactivity.
                </p>
                <p className="mb-3">
                    <strong>Subscription and billing data:</strong> Retained for the legally required period to comply with tax and accounting obligations (typically 6-10 years under Spanish legislation).
                </p>
                <p className="m-0">
                    <strong>Link analytics:</strong> Access data will be anonymized after 12 months from collection.
                </p>
            </div>

            <h2 className="text-2xl font-black italic mt-12 mb-6 flex items-baseline gap-3">
                <span className="text-4xl text-dark/20">07</span>
                Your Rights
            </h2>
            <p className="mb-6">
                As a user, you have the right to access, rectify, delete your data, limit processing, or object to it.
            </p>
            <p>
                To exercise these rights, contact us at <a href="mailto:help@linkkk.dev" className="font-bold underline decoration-2 decoration-primary underline-offset-2 hover:text-primary transition-colors">help@linkkk.dev</a>.
            </p>
        </div>
    );
}

