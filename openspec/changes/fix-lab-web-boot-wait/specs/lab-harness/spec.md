# Spec Delta: lab-harness

## MODIFIED Requirements

### Requirement: The lab drives headless and Web GUI surfaces

The lab SHALL drive `dsh --profile <name> --json` and parse its events, SHALL launch the isolated web profile on an OS-assigned port, SHALL open it with Playwright, and SHALL call the review channel over HTTP with the startup token and cookie.

#### Scenario: Headless events are parsed

- **WHEN** a headless run completes
- **THEN** the lab exposes the session, tool call, tool result, final and error events
- **AND** the report records the exit status and final reason

#### Scenario: The Web GUI opens

- **WHEN** a web scenario opens the startup URL
- **THEN** the page loads without an uncaught page error
- **AND** the driver waits until the body carries text and the client boot screen is gone, so the page a scenario reads is the mounted application
- **AND** a boot screen still shown at the deadline fails the run with the uncaught page error recorded before the deadline when there is one, and otherwise with that screen's text
- **AND** a page that went away before the deadline, or an empty body, is named as such
- **AND** the report keeps a screenshot of the mounted application

#### Scenario: The review channel answers

- **WHEN** a web scenario posts a client-request envelope to the review channel
- **THEN** the response carries the endpoint result
- **AND** the request uses the cookie obtained from the startup URL

#### Scenario: Onboarding is dismissed

- **WHEN** the page shows the preview notice or the get-started dialog
- **THEN** the web driver dismisses it before the scenario reads the page
- **AND** it dismisses the notice after the application shell has mounted, so the notice is not opened again behind the dismissal

#### Scenario: A workspace is selected

- **WHEN** the page asks for a workspace
- **THEN** the web driver selects the scenario's project directory
- **AND** the page shows that workspace before the scenario sends a message
