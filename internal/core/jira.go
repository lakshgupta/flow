package core

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// TokenCredentialEnvVar is the environment variable read for Jira API
// credentials at sync time. Tokens are never persisted in workspace config.
const JiraTokenEnvVar = "FLOW_JIRA_API_TOKEN"

const (
	jiraRequestTimeout   = 30 * time.Second
	maxJiraResponseBytes = 4 << 20
)

// JiraIssue is the mirrored subset of a Jira issue.
type JiraIssue struct {
	Key         string   `json:"key"`
	Summary     string   `json:"summary"`
	Description string   `json:"description"`
	Status      string   `json:"status"`
	Labels      []string `json:"labels,omitempty"`
	URL         string   `json:"url"`
	IssueType   string   `json:"issueType,omitempty"`
	ParentKey   string   `json:"parentKey,omitempty"`
	EpicLink    string   `json:"epicLink,omitempty"`
}

// JiraClient fetches issues for one project key. Implementations must be
// read-only: Flow never writes back to the tracker. Aha support later
// implements the same shape behind an adapter.
type JiraClient interface {
	FetchIssues(projectKey string) ([]JiraIssue, error)
}

// JiraRESTClient talks to the Jira REST API v2 over HTTP.
type JiraRESTClient struct {
	Host    string
	Email   string
	Token   string
	HTTP    *http.Client
	timeout time.Duration
}

// NewJiraRESTClient builds a REST client for a Jira base URL, for example
// "https://example.atlassian.net". The token is used as a bearer token when
// non-empty and email is empty; when email is provided, Basic auth is used.
func NewJiraRESTClient(host string, token string, httpClient *http.Client) (*JiraRESTClient, error) {
	return NewJiraRESTClientWithEmail(host, "", token, httpClient)
}

// NewJiraRESTClientWithEmail builds a REST client with optional email for Basic auth.
func NewJiraRESTClientWithEmail(host string, email string, token string, httpClient *http.Client) (*JiraRESTClient, error) {
	host = strings.TrimRight(strings.TrimSpace(host), "/")
	if host == "" {
		return nil, fmt.Errorf("jira host must not be empty")
	}
	parsed, err := url.Parse(host)
	if err != nil || parsed.Scheme == "" || parsed.Host == "" {
		return nil, fmt.Errorf("jira host %q is not a valid URL", host)
	}
	if httpClient == nil {
		httpClient = &http.Client{Timeout: jiraRequestTimeout}
	}
	return &JiraRESTClient{
		Host:    host,
		Email:   strings.TrimSpace(email),
		Token:   strings.TrimSpace(token),
		HTTP:    httpClient,
		timeout: jiraRequestTimeout,
	}, nil
}

func (client *JiraRESTClient) fetchIssuesPage(searchAPI string) ([]byte, error) {
	timeout := client.timeout
	if timeout <= 0 {
		timeout = jiraRequestTimeout
	}
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()

	request, err := http.NewRequestWithContext(ctx, http.MethodGet, searchAPI, nil)
	if err != nil {
		return nil, fmt.Errorf("build jira request: %w", err)
	}
	request.Header.Set("Accept", "application/json")
	if client.Token != "" {
		if client.Email != "" {
			request.SetBasicAuth(client.Email, client.Token)
		} else {
			request.Header.Set("Authorization", "Bearer "+client.Token)
		}
	}

	response, err := client.HTTP.Do(request)
	if err != nil {
		return nil, fmt.Errorf("call jira search: %w", err)
	}
	defer response.Body.Close()

	payload, err := io.ReadAll(io.LimitReader(response.Body, maxJiraResponseBytes+1))
	if err != nil {
		return nil, fmt.Errorf("read jira response: %w", err)
	}
	if len(payload) > maxJiraResponseBytes {
		return nil, fmt.Errorf("jira response exceeds %d bytes", maxJiraResponseBytes)
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return nil, fmt.Errorf("jira search failed: HTTP %d", response.StatusCode)
	}
	return payload, nil
}

// FetchIssues implements JiraClient using paginated search requests.
func (client *JiraRESTClient) FetchIssues(projectKey string) ([]JiraIssue, error) {
	projectKey = strings.TrimSpace(projectKey)
	if projectKey == "" {
		return nil, fmt.Errorf("project key must not be empty")
	}

	issues := []JiraIssue{}
	startAt := 0
	maxResults := 50

	for {
		searchAPI := client.Host + "/rest/api/2/search?jql=" + url.QueryEscape(fmt.Sprintf("project = %q ORDER BY key ASC", projectKey)) +
			fmt.Sprintf("&startAt=%d&maxResults=%d&fields=summary,description,status,labels,issuetype,parent", startAt, maxResults)

		payload, err := client.fetchIssuesPage(searchAPI)
		if err != nil {
			return nil, err
		}

		var page struct {
			Issues []struct {
				Key    string `json:"key"`
				Self   string `json:"self"`
				Fields struct {
					Summary     string   `json:"summary"`
					Description string   `json:"description"`
					Labels      []string `json:"labels"`
					Status      struct {
						Name string `json:"name"`
					} `json:"status"`
					IssueType struct {
						Name string `json:"name"`
					} `json:"issuetype"`
					Parent *struct {
						Key string `json:"key"`
					} `json:"parent"`
					// EpicLink for older Jira instances (custom field). We try common IDs.
					EpicLink string `json:"customfield_10014"`
				} `json:"fields"`
			} `json:"issues"`
		}
		if err := json.Unmarshal(payload, &page); err != nil {
			return nil, fmt.Errorf("parse jira response: %w", err)
		}

		for _, issue := range page.Issues {
			parentKey := ""
			if issue.Fields.Parent != nil {
				parentKey = issue.Fields.Parent.Key
			}
			epicLink := strings.TrimSpace(issue.Fields.EpicLink)
			// Some instances use customfield_10008 for Epic Link; try to capture from raw if needed (fallback to parent)
			issues = append(issues, JiraIssue{
				Key:         issue.Key,
				Summary:     issue.Fields.Summary,
				Description: issue.Fields.Description,
				Status:      issue.Fields.Status.Name,
				Labels:      issue.Fields.Labels,
				URL:         client.Host + "/browse/" + issue.Key,
				IssueType:   issue.Fields.IssueType.Name,
				ParentKey:   parentKey,
				EpicLink:    epicLink,
			})
		}

		if len(page.Issues) < maxResults {
			break
		}
		startAt += len(page.Issues)
	}

	return issues, nil
}
