// INQUEST's logo mark (the mint seal with the Q and check, cropped from the app icon). Decorative next to the "INQUEST"
// wordmark, so it has an empty alt. INQUEST chrome only: the partner marketplace keeps its own brand.
import Image from "next/image";

export function Logo({ size = 28, className }: { size?: number; className?: string }) {
  return (
    <Image
      src="/logo-mark.png"
      alt=""
      width={size}
      height={size}
      className={className}
      style={{ borderRadius: "50%", flex: "none" }}
      priority
    />
  );
}
