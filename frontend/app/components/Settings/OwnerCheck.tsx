"use client";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { FcGoogle } from "react-icons/fc";
import { TbBrandGithub, TbCircleCheck } from "react-icons/tb";
import Button from "@/app/components/ui/Button/Button";
import type { User } from "@/app/stores/authStore";
import { needsProvider, providerName } from "@/app/utils/accountOwner";

interface OwnerCheckProps {
  id: string;
  user: User | null;
  reason: string;
  password: string;
  onPasswordChange: (value: string) => void;
  confirmed: boolean;
  onConfirm: () => void;
}

/**
 * What the server asks for before a change that could take the account away: the
 * password, or confirming with Google or GitHub when there is none.
 */
export default function OwnerCheck({ id, user, reason, password, onPasswordChange, confirmed, onConfirm }: OwnerCheckProps) {
  const t = useTranslations("SettingsPage");

  if (needsProvider(user)) {
    const provider = providerName(user?.oauthProvider);
    return confirmed ? (
      <p role="status" className="flex items-center gap-2 text-sm font-bold">
        <TbCircleCheck size={20} aria-hidden /> {t("ownerConfirmed", { provider })}
      </p>
    ) : (
      <div>
        <p id={`${id}-reason`} className="mb-2 text-sm text-dark/70">{t("ownerConfirmReason", { provider })}</p>
        <Button
          variant="outline"
          size="sm"
          rounded="xl"
          leftIcon={user?.oauthProvider === "github" ? <TbBrandGithub size={20} /> : <FcGoogle size={20} />}
          onClick={onConfirm}
          aria-describedby={`${id}-reason`}
          className="bg-transparent hover:bg-info hover:text-dark border border-dark"
        >
          {t("ownerConfirm", { provider })}
        </Button>
      </div>
    );
  }

  return (
    <div>
      <input
        type="password"
        value={password}
        onChange={(e) => onPasswordChange(e.target.value)}
        placeholder={t("currentPassword")}
        aria-label={t("currentPassword")}
        aria-describedby={`${id}-reason`}
        autoComplete="current-password"
        className="w-full p-3 bg-dark/5 rounded-xl border-2 border-dashed border-transparent focus:border-dark outline-none transition-colors"
      />
      <p id={`${id}-reason`} className="mt-1 text-sm text-dark/70">
        {reason}{" "}
        <Link href="/auth/forgot-password" className="font-bold underline">{t("forgotPasswordLink")}</Link>
      </p>
    </div>
  );
}
