import s from "./Simulated.module.css";

/** The label every mocked on-chain step carries, next to the step itself. */
export function Simulated({ text = "Simulated", short }: { text?: string; short?: string }) {
  return (
    <span className={s.tag} title="No transaction is sent to Solana in simulated mode.">
      {short ? (
        <>
          <span className={s.long}>{text}</span>
          <span className={s.short}>{short}</span>
        </>
      ) : (
        text
      )}
    </span>
  );
}
