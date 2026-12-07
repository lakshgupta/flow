//go:build linux && cgo

package desktop

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// TestPinchHookConsumesAndForwards compiles the GTK harness in testdata
// together with the production pinch implementation and runs it. The harness
// installs the real hook, sends synthetic touchpad pinches, and asserts that
// each event is consumed (so WebKit cannot page-zoom) and forwarded to the page
// with the correct point.
//
// It needs a GTK display and the GTK/WebKit development packages; without them
// the test skips.
func TestPinchHookConsumesAndForwards(t *testing.T) {
	if _, err := exec.LookPath("cc"); err != nil {
		t.Skip("no C compiler available")
	}
	if err := exec.Command("pkg-config", "--exists", "gtk+-3.0", "webkit2gtk-4.1").Run(); err != nil {
		t.Skip("gtk+-3.0/webkit2gtk-4.1 pkg-config files not available")
	}

	cflags, err := exec.Command("pkg-config", "--cflags", "gtk+-3.0", "webkit2gtk-4.1").Output()
	if err != nil {
		t.Fatalf("pkg-config --cflags: %v", err)
	}
	libs, err := exec.Command("pkg-config", "--libs", "gtk+-3.0", "webkit2gtk-4.1").Output()
	if err != nil {
		t.Fatalf("pkg-config --libs: %v", err)
	}

	_, thisFile, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("cannot locate test source directory")
	}
	dir := filepath.Dir(thisFile)
	binary := filepath.Join(t.TempDir(), "pinch-harness")

	args := []string{"-o", binary, "-I", filepath.Join(dir, "pinch")}
	args = append(args, strings.Fields(string(cflags))...)
	args = append(args,
		filepath.Join(dir, "testdata", "pinch_harness.c"),
		filepath.Join(dir, "pinch", "pinch_linux.c"),
	)
	args = append(args, strings.Fields(string(libs))...)
	if output, err := exec.Command("cc", args...).CombinedOutput(); err != nil {
		t.Fatalf("building pinch harness: %v\n%s", err, output)
	}

	command := exec.Command(binary)
	command.Env = os.Environ()
	output, err := command.CombinedOutput()
	if err != nil {
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) && exitErr.ExitCode() == 77 {
			t.Skipf("no GTK display: %s", output)
		}
		t.Fatalf("pinch harness failed: %v\n%s", err, output)
	}
	t.Logf("%s", output)
}
