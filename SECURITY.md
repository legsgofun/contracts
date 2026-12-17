# Security policy

## Reporting a vulnerability

Report vulnerabilities privately through GitHub's private vulnerability reporting on this repository:
open the **Security** tab and choose **Report a vulnerability**.

Please include the affected contract and function, the impact, and steps or a test that reproduce the issue.

Do not open a public issue or pull request, and do not disclose the issue publicly in any other way, before a fix
is in place.

## Scope

The contracts in `contracts/BNB/flap-nft/` and their deployments listed in `deployments/56.json`.
`contracts/BNB/flap-nft/mocks/` is test code and is not deployed. The flap.sh and PancakeSwap contracts the system
calls are out of scope; report issues in those to their maintainers.

The contracts have not been audited.
