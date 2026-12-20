import { render } from "preact";
import { useEffect, useState } from "preact/hooks";
import { ArrowLeft, ArrowRight, CheckCircle2, KeyRound, Mail, RotateCcw } from "lucide-preact";
import { Brand, request, useTask } from "./common.js";

const root = document.getElementById("app")!;
const data = root.dataset;
const control = data.console === "true";
const google = data.google === "true";
const href = data.return || "/";

function SignIn() {
  const [stage, setStage] = useState<"email" | "code" | "request" | "sent">("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [seconds, setSeconds] = useState(0);
  const [info, setInfo] = useState("");
  const { run, pending, feedback } = useTask();
  useEffect(() => {
    if (!seconds) return;
    const timer = setTimeout(() => setSeconds(seconds - 1), 1000);
    return () => clearTimeout(timer);
  }, [seconds]);
  const verify = stage === "code",
    access = stage === "request",
    sent = stage === "sent";
  const send = async () => {
    await request("/_pk/code", { email });
    setSeconds(45);
    setStage("code");
  };
  async function submit() {
    if (verify) {
      await request("/_pk/verify", { email, code });
      location.replace(href);
    } else if (access) {
      await request("/_pk/request", { email });
      setStage("sent");
    } else await send();
  }
  const reset = () => {
    setStage("email");
    setCode("");
    setInfo("");
    void run(async () => {});
  };
  return (
    <main class="auth-shell">
      <div class="login-main">
        <Brand />
        <div class="login-card">
          {(verify || access) && (
            <button type="button" class="back ghost" onClick={reset}>
              <ArrowLeft />
              Back
            </button>
          )}
          <div class={"login-icon is-" + stage} aria-hidden="true">
            {sent ? <CheckCircle2 /> : verify ? <Mail /> : <KeyRound />}
          </div>
          <h1>
            {sent
              ? "Request sent"
              : access
                ? "Request access"
                : verify
                  ? "Check your email"
                  : control
                    ? "Sign in to Pierkit"
                    : `Sign in to ${data.title}`}
          </h1>
          <p>
            {sent ? (
              "Once the owner approves your address, return here to sign in."
            ) : access ? (
              "Ask the app owner to add your email address."
            ) : verify ? (
              <>
                If your address has access, a six-digit code is on its way to <strong>{email}</strong>.
                It expires in 10 minutes.
              </>
            ) : control ? (
              "Use your administrator email to open the console."
            ) : (
              "Enter your email and we’ll send a one-time sign-in code."
            )}
          </p>
          {!sent ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void run(submit);
              }}
            >
              {verify ? (
                <label>
                  Sign-in code
                  <input
                    key="code"
                    class="code-input"
                    type="text"
                    value={code}
                    autoFocus
                    inputMode="numeric"
                    pattern="[0-9]{6}"
                    maxLength={6}
                    required
                    placeholder="000000"
                    autoComplete="one-time-code"
                    onInput={(e) => setCode(e.currentTarget.value.replace(/\D/g, ""))}
                  />
                </label>
              ) : (
                <label>
                  Email address
                  <input
                    key="email"
                    type="email"
                    autoComplete="email"
                    required
                    placeholder="you@company.com"
                    value={email}
                    onInput={(e) => setEmail(e.currentTarget.value.trim())}
                  />
                </label>
              )}
              {feedback}
              <button class="primary large" disabled={pending || (verify && code.length !== 6)}>
                {pending
                  ? "Please wait…"
                  : access
                    ? "Request access"
                    : verify
                      ? "Sign in"
                      : "Email me a code"}
                <ArrowRight />
              </button>
              {verify && (
                <button
                  type="button"
                  class="ghost resend"
                  disabled={pending || seconds > 0}
                  onClick={() =>
                    void run(async () => {
                      await send();
                      setInfo("Another code was requested.");
                    })
                  }
                >
                  <RotateCcw />
                  {seconds ? `Resend in ${seconds}s` : "Resend code"}
                </button>
              )}
              {info && <small role="status">{info}</small>}
            </form>
          ) : (
            <button class="primary large" onClick={reset}>
              Back to sign in
            </button>
          )}
          {stage === "email" && google && (
            <>
              <div class="or">or</div>
              <a class="button large" href={"/_pk/google?return=" + encodeURIComponent(href)}>
                Continue with Google
              </a>
            </>
          )}
          {data.request === "true" && !access && !sent && (
            <div class="access-help">
              Need permission?{" "}
              <button
                type="button"
                class="inline"
                onClick={() => {
                  reset();
                  setStage("request");
                }}
              >
                Request access
              </button>
            </div>
          )}
        </div>
        <div class="login-host">{location.hostname}</div>
      </div>
    </main>
  );
}
render(<SignIn />, root);
