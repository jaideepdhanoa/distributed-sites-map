# Protected preview readback

Update `config/reviewed-preview.json` in a reviewed PR to main after reviewing the candidate application code, especially its login handler. Record the open PR number, its exact head branch and full commit SHA, and the immutable Vercel deployment ID and HTTPS origin for that revision. Obtain those values from the project’s deployment details. A newer commit or deployment requires a fresh pin.

After the pin reaches main, run **Protected preview readback** from the GitHub Actions tab on **main** and enter the same SHA. The runner checks the GitHub PR, Vercel project and build identity before QA sign-in. It walks both screen sizes using same-origin reads and prints aggregate outcomes. Browser traffic and private records stay off Actions artifacts.

The job uses the existing repository credentials `VERCEL_TOKEN`, `E2E_USERNAME` and `E2E_PASSWORD`. The Vercel account credential goes only to the Vercel control plane. The preview receives a short-lived identity from its own project. If Vercel reports an identity mismatch, check whether the project's Trusted Sources policy allows its own development identity to reach preview. Review any access-policy change separately.
