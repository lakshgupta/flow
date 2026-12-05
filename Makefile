# Local Go helpers. Frontend commands live in frontend/package.json, and the
# build and packaging walkthrough lives in docs/build.md.

.PHONY: test-race check-taskfile-temps

# Run the Go suite under the race detector. Shared executor and index state is
# only observable here: plain `go test` passes even when a run's stdin or the
# temp-file sweeps race.
test-race:
	go test -race ./...

# Guard against a generated Taskfile escaping .flow/tmp: one older than a day
# anywhere else means a run wrote its temp file outside the swept directory.
check-taskfile-temps:
	@bash scripts/check-taskfile-temps.sh
