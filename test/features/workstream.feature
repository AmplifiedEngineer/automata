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
