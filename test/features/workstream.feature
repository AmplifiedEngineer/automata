Feature: Deliver an assigned issue through human review
  Background:
    Given an assigned issue is in progress

  Scenario: Deliver a verified change
    When the daemon processes the issue
    Then one pull request is ready for human review
    And the ticket contains a link to the pull request

  Scenario: A material question is answered in the original review thread
    Given the issue has a pull request ready for review
    And a reviewer asks for an ambiguous change
    When the daemon processes the issue
    Then the reviewer receives a question in the original thread
    When the reviewer clarifies the expected behaviour
    And the daemon processes the issue
    Then the correction appears in the same pull request and thread

  Scenario: Ownership changes during verification
    Given another engineer takes ownership during testing
    When the daemon processes the issue
    Then no branch is published and no pull request is opened

  Scenario: Recover after a push succeeds and acknowledgement is lost
    Given publication is interrupted after pushing the branch
    When the daemon processes the issue
    And the daemon restarts and retries
    Then one pull request is ready for human review
    And the implementation has run only once

  Scenario: Pause during verification and resume after a restart
    Given the operator pauses the workstream during its checks
    When the daemon processes the issue
    Then the review checkpoint is durable and the pull request is unpublished
    When the daemon restarts and retries
    Then no branch is published and no pull request is opened
    When the operator resumes the workstream
    And the daemon processes the issue
    Then one pull request is ready for human review
    And the implementation has run only once

  Scenario: A side request changes the plan before publication
    Given the operator adds context and a side request during verification
    When the daemon processes the issue
    Then no branch is published and no pull request is opened
    When the daemon restarts and retries
    And the daemon processes the issue
    Then the revised plan and implementation both receive the saved direction
    And one pull request is ready for human review

  Scenario: The operator rejects the ticket comment
    Given the operator will reject the ticket comment
    When the daemon processes the issue
    Then one pull request is ready for human review
    And the ticket is not left waiting in receipt
    And no comment is posted to the ticket
    And the rejection is recorded for the dashboard

  Scenario: The older ticket goes first
    Given the queue allows two parallel workstreams
    And DEMO-1 is assigned, expecting "src/a.ts" and changing "src/a.ts"
    When the daemon processes the issue
    Then DEMO-1 has opened a pull request
    When DEMO-2 is assigned, expecting "src/a.ts" and changing "src/a.ts"
    And the daemon processes the issue
    Then DEMO-2 has not run the implementation
    And DEMO-2 has no pull request
    And DEMO-2 waits on "DEMO-1"
    And DEMO-2 recorded one dependency wait naming "src/a.ts"
    When the pull request of DEMO-1 is merged
    And the daemon processes the issue
    Then DEMO-2 has opened a pull request

  Scenario: A ticket in receipt does not block an unrelated ticket
    Given the queue allows two parallel workstreams
    And the receipt comment is left awaiting approval
    And DEMO-1 is assigned, expecting "src/a.ts" and changing "src/a.ts"
    When the daemon processes the issue
    Then DEMO-1 has opened a pull request
    And DEMO-1 is still in receipt
    When DEMO-2 is assigned, expecting "src/b.ts" and changing "src/b.ts"
    And the daemon processes the issue
    Then DEMO-2 never waited for another ticket
    And DEMO-2 has opened a pull request

  Scenario: A file found only at review waits for the older ticket
    Given the queue allows two parallel workstreams
    And DEMO-1 is assigned, expecting "src/a.ts" and changing "src/a.ts"
    When the daemon processes the issue
    Then DEMO-1 has opened a pull request
    When DEMO-2 is assigned, expecting nothing and changing "src/a.ts"
    And the daemon processes the issue
    Then DEMO-2 has no pull request
    And DEMO-2 is held at review
    When the base branch moves
    And the pull request of DEMO-1 is merged
    And the daemon processes the issue
    Then DEMO-2 has run the implementation 2 times
    And DEMO-2 has opened a pull request
    And the pull request of DEMO-2 contains the moved base
    And DEMO-2 was not finished as superseded or base-changed

  Scenario: A chain of tickets on one file is served in order
    Given the queue allows two parallel workstreams
    And DEMO-1 is assigned, expecting "src/a.ts" and changing "src/a.ts"
    When the daemon processes the issue
    Then DEMO-1 has opened a pull request
    When DEMO-2 is assigned, expecting "src/a.ts" and changing "src/a.ts"
    And the daemon processes the issue
    And DEMO-3 is assigned, expecting "src/a.ts" and changing "src/a.ts"
    And the daemon processes the issue
    Then DEMO-2 waits on "DEMO-1"
    And DEMO-3 waits on "DEMO-1, DEMO-2"
    When the pull request of DEMO-1 is merged
    And the daemon processes the issue
    Then DEMO-2 has opened a pull request
    And DEMO-3 has no pull request
    And DEMO-3 waits on "DEMO-2"

  Scenario: A restart keeps a waiting ticket waiting
    Given the queue allows two parallel workstreams
    And DEMO-1 is assigned, expecting "src/a.ts" and changing "src/a.ts"
    When the daemon processes the issue
    And DEMO-2 is assigned, expecting "src/a.ts" and changing "src/a.ts"
    And the daemon processes the issue
    Then DEMO-2 waits on "DEMO-1"
    When the daemon restarts
    And the daemon processes the issue
    Then DEMO-2 waits on "DEMO-1"
    And DEMO-2 recorded one dependency wait naming "src/a.ts"

  Scenario: The operator releases a waiting ticket
    Given the queue allows two parallel workstreams
    And DEMO-1 is assigned, expecting "src/a.ts" and changing "src/a.ts"
    When the daemon processes the issue
    And DEMO-2 is assigned, expecting "src/a.ts" and changing "src/a.ts"
    And the daemon processes the issue
    Then DEMO-2 waits on "DEMO-1"
    When the operator releases DEMO-2 from DEMO-1
    And the daemon processes the issue
    Then DEMO-2 has opened a pull request
    And DEMO-1 still has its pull request open

  Scenario: Two tickets that both reach review do not deadlock
    Given the queue allows two parallel workstreams
    And DEMO-1 is assigned, expecting nothing and changing "src/a.ts"
    And DEMO-2 is assigned, expecting nothing and changing "src/a.ts"
    And the implementation of DEMO-2 waits until DEMO-1 has committed
    When the daemon processes the issue
    Then DEMO-1 has opened a pull request
    And DEMO-2 has no pull request
    And DEMO-2 has run the implementation 1 times
    And DEMO-2 is held at review
    And DEMO-2 waits on "DEMO-1"

  Scenario: The base moves while a ticket waits before building
    Given the queue allows two parallel workstreams
    And DEMO-1 is assigned, expecting "src/a.ts" and changing "src/a.ts"
    When the daemon processes the issue
    Then DEMO-1 has opened a pull request
    When DEMO-2 is assigned, expecting "src/a.ts" and changing "src/a.ts"
    And the daemon processes the issue
    Then DEMO-2 waits on "DEMO-1"
    When the base branch moves
    And the pull request of DEMO-1 is merged
    And the daemon processes the issue
    Then the implementation of DEMO-2 received the moved base in a fresh worktree
    And DEMO-2 has opened a pull request
    And the pull request of DEMO-2 contains the moved base
    And DEMO-2 was not finished as superseded or base-changed

  Scenario: A ticket with an open pull request is repaired without waiting
    Given the queue allows two parallel workstreams
    And DEMO-2 is assigned, expecting "src/a.ts" and changing "src/a.ts"
    When the daemon processes the issue
    Then DEMO-2 has opened a pull request
    When DEMO-1 is assigned, expecting "src/a.ts" and changing "src/a.ts"
    And the daemon processes the issue
    And the queue puts DEMO-1 before DEMO-2
    And the daemon processes the issue
    Then DEMO-1 has opened a pull request
    When hosted checks fail for DEMO-2
    And the daemon processes the issue
    Then DEMO-2 has run the implementation 2 times
    And DEMO-2 never waited for another ticket

  Scenario: A merged blocker releases a waiting ticket under the Jira workflow
    Given the queue allows two parallel workstreams and the Jira workflow
    And DEMO-1 is assigned, expecting "src/a.ts" and changing "src/a.ts"
    When the daemon processes the issue
    Then DEMO-1 has opened a pull request
    And DEMO-1 is handed off for review
    When DEMO-2 is assigned, expecting "src/a.ts" and changing "src/a.ts"
    And the daemon processes the issue
    Then DEMO-2 has not run the implementation
    And DEMO-2 waits on "DEMO-1"
    When the pull request of DEMO-1 is merged
    And the daemon processes the issue
    Then DEMO-2 has opened a pull request

  Scenario: A question from the older ticket does not release the newer one
    Given the queue allows two parallel workstreams
    And DEMO-1 is assigned, expecting "src/a.ts" and changing "src/a.ts"
    And the implementation of DEMO-1 asks "Which module owns this?"
    When the daemon processes the issue
    Then DEMO-1 has no pull request
    When DEMO-2 is assigned, expecting "src/a.ts" and changing "src/a.ts"
    And the daemon processes the issue
    Then DEMO-2 has not run the implementation
    And DEMO-2 waits on "DEMO-1"

  Scenario: A blocker whose pull request is closed unmerged releases a waiting ticket
    Given the queue allows two parallel workstreams
    And DEMO-1 is assigned, expecting "src/a.ts" and changing "src/a.ts"
    When the daemon processes the issue
    Then DEMO-1 has opened a pull request
    When DEMO-2 is assigned, expecting "src/a.ts" and changing "src/a.ts"
    And the daemon processes the issue
    Then DEMO-2 waits on "DEMO-1"
    When the pull request of DEMO-1 is closed without merging
    And the daemon processes the issue
    Then DEMO-2 has opened a pull request

  Scenario: A stopped blocker releases a waiting ticket
    Given the queue allows two parallel workstreams
    And DEMO-1 is assigned, expecting "src/a.ts" and changing "src/a.ts"
    When the daemon processes the issue
    Then DEMO-1 has opened a pull request
    When DEMO-2 is assigned, expecting "src/a.ts" and changing "src/a.ts"
    And the daemon processes the issue
    Then DEMO-2 waits on "DEMO-1"
    When the operator stops DEMO-1
    And the daemon processes the issue
    Then DEMO-2 has opened a pull request

  Scenario: An unreadable pull request of an unrelated ticket does not fail the gate
    Given the queue allows two parallel workstreams
    And DEMO-1 is assigned, expecting "src/b.ts" and changing "src/b.ts"
    When the daemon processes the issue
    Then DEMO-1 has opened a pull request
    When the pull request of DEMO-1 can no longer be read
    And DEMO-2 is assigned, expecting "src/a.ts" and changing "src/a.ts"
    And the daemon processes the issue
    Then DEMO-2 never waited for another ticket
    And DEMO-2 has opened a pull request

  Scenario: A blocker whose direction changes before it opens a pull request keeps its claim
    Given the queue allows two parallel workstreams
    And DEMO-1 is assigned, expecting "src/a.ts" and changing "src/a.ts"
    And the direction of DEMO-1 changes during its checks
    When the daemon processes the issue
    And the daemon processes the issue
    Then DEMO-1 was finished as "direction-changed"
    And DEMO-1 has no pull request
    When the operator pauses DEMO-1
    And DEMO-2 is assigned, expecting "src/a.ts" and changing "src/a.ts"
    And the daemon processes the issue
    Then DEMO-2 has not run the implementation
    And DEMO-2 waits on "DEMO-1"

  Scenario: A blocker whose base moves under it before it opens a pull request keeps its claim
    Given the queue allows two parallel workstreams
    And DEMO-1 is assigned, expecting "src/a.ts" and changing "src/a.ts"
    And the base moves and the implementation of DEMO-1 fails once
    When the daemon processes the issue
    And the daemon restarts and retries
    Then DEMO-1 was finished as "base-changed"
    And DEMO-1 has no pull request
    When the operator pauses DEMO-1
    And DEMO-2 is assigned, expecting "src/a.ts" and changing "src/a.ts"
    And the daemon processes the issue
    Then DEMO-2 has not run the implementation
    And DEMO-2 waits on "DEMO-1"

  Scenario: A reorder hands the claim to the ticket that now goes first
    Given the queue allows two parallel workstreams
    And DEMO-1 is assigned, expecting "src/a.ts" and changing "src/a.ts"
    And the implementation of DEMO-1 asks "Which module owns this?"
    When the daemon processes the issue
    And DEMO-2 is assigned, expecting "src/a.ts" and changing "src/a.ts"
    And the daemon processes the issue
    Then DEMO-1 never waited for another ticket
    And DEMO-2 waits on "DEMO-1"
    When the queue puts DEMO-2 before DEMO-1
    And DEMO-1 is answered
    And the daemon processes the issue
    Then DEMO-2 has opened a pull request
    And DEMO-1 waits on "DEMO-2"
