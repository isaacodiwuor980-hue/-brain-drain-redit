import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { SignInScreen } from "./SignInScreen";
import { SignupWizard } from "./SignupWizard";

const noopAsync = async () => undefined;

function renderSignIn() {
  return renderToStaticMarkup(
    <SignInScreen
      signingIn={false}
      onGoogleSignIn={noopAsync}
      onEmailSignIn={noopAsync}
      onCreateAccount={() => undefined}
      onContinueAsGuest={noopAsync}
      onPasswordReset={noopAsync}
    />,
  );
}

describe("startup sign-in screen", () => {
  it("renders the reference layout with our own product identity", () => {
    const html = renderSignIn();
    expect(html).toContain("Log in to MindSpool");
    expect(html).toContain("English (US)");
    expect(html).toContain("Forgot password?");
    expect(html).toContain("Continue with Google");
    expect(html).toContain("Create new account");
    expect(html).toContain("Continue as guest");
    expect(html).toContain("/terms-of-service.html");
    expect(html).toContain("/privacy-policy.html");
  });

  it("never impersonates another product's login", () => {
    const html = renderSignIn();
    expect(html.toLowerCase()).not.toContain("facebook");
    expect(html.toLowerCase()).not.toContain("meta");
  });

  it("does not claim to support phone sign-in", () => {
    const html = renderSignIn();
    expect(html).not.toContain("Mobile number or email");
    expect(html).toContain('type="email"');
  });
});

describe("sign-up wizard", () => {
  it("opens on the name step and offers an escape to log in", () => {
    const html = renderToStaticMarkup(
      <SignupWizard
        signingIn={false}
        onCancel={() => undefined}
        onSignUp={async () => ({ needsEmailConfirmation: false })}
      />,
    );
    expect(html).toContain("What&#x27;s your name?");
    expect(html).toContain("First name");
    expect(html).toContain("Last name");
    expect(html).toContain("Step 1 of 5");
    expect(html).toContain("Already have an account?");
  });

  it("stays on one decision per screen", () => {
    const html = renderToStaticMarkup(
      <SignupWizard
        signingIn={false}
        onCancel={() => undefined}
        onSignUp={async () => ({ needsEmailConfirmation: false })}
      />,
    );
    // Birthday, gender and credentials must not be on the name screen.
    expect(html).not.toContain("What&#x27;s your birthday?");
    expect(html).not.toContain("What&#x27;s your gender?");
    expect(html).not.toContain('type="password"');
  });

  it("does not collect a confirmation code it cannot send", () => {
    const html = renderToStaticMarkup(
      <SignupWizard
        signingIn={false}
        onCancel={() => undefined}
        onSignUp={async () => ({ needsEmailConfirmation: false })}
      />,
    );
    expect(html.toLowerCase()).not.toContain("confirmation code");
    expect(html.toLowerCase()).not.toContain("facebook");
  });
});
