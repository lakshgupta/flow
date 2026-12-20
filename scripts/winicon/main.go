// Command winicon generates the Windows resource object files (.syso) that
// embed the application icon into flow.exe. Go includes files named
// rsrc_windows_<arch>.syso in the cmd/flow package automatically.
//
// Run from the repository root after regenerating packaging/windows/flow.ico:
//
//	go run ./scripts/winicon
package main

import (
	"flag"
	"fmt"
	"os"
	"path/filepath"

	"github.com/tc-hib/winres"
)

func main() {
	iconPath := flag.String("icon", "packaging/windows/flow.ico", "path to the multi-size Windows .ico file")
	outDir := flag.String("out", "cmd/flow", "directory for the generated .syso files")
	flag.Parse()

	iconFile, err := os.Open(*iconPath)
	if err != nil {
		fatal(err)
	}
	defer iconFile.Close()

	icon, err := winres.LoadICO(iconFile)
	if err != nil {
		fatal(err)
	}

	targets := []struct {
		name string
		arch winres.Arch
	}{
		{"amd64", winres.ArchAMD64},
		{"arm64", winres.ArchARM64},
	}

	for _, target := range targets {
		resources := winres.ResourceSet{}
		// Wails loads the application icon from resource id 3 for Windows
		// dialogs, and Windows Explorer uses the first group icon in the exe.
		if err := resources.SetIcon(winres.ID(3), icon); err != nil {
			fatal(err)
		}

		outputPath := filepath.Join(*outDir, "rsrc_windows_"+target.name+".syso")
		output, err := os.Create(outputPath)
		if err != nil {
			fatal(err)
		}
		if err := resources.WriteObject(output, target.arch); err != nil {
			output.Close()
			fatal(err)
		}
		if err := output.Close(); err != nil {
			fatal(err)
		}
		fmt.Println("Wrote", outputPath)
	}
}

func fatal(err error) {
	fmt.Fprintln(os.Stderr, "winicon:", err)
	os.Exit(1)
}
