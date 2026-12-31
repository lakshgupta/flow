package desktop

// windowRect is a plain screen rectangle used for window placement checks.
// Keeping it independent from the Wails types lets the clamping logic be
// unit-tested without the desktop build tags.
type windowRect struct {
	X      int
	Y      int
	Width  int
	Height int
}

// visibleTitlebarWidth and visibleTitlebarHeight describe how much of a
// window's top edge must stay inside a monitor work area for the user to grab
// it and move the window back.
const (
	visibleTitlebarWidth  = 160
	visibleTitlebarHeight = 48
)

func rectIntersectionArea(a, b windowRect) int {
	left := max(a.X, b.X)
	top := max(a.Y, b.Y)
	right := min(a.X+a.Width, b.X+b.Width)
	bottom := min(a.Y+a.Height, b.Y+b.Height)
	if right <= left || bottom <= top {
		return 0
	}
	return (right - left) * (bottom - top)
}

func rectCenterDistanceSquared(a, b windowRect) int {
	ax := a.X + a.Width/2
	ay := a.Y + a.Height/2
	bx := b.X + b.Width/2
	by := b.Y + b.Height/2
	dx := ax - bx
	dy := ay - by
	return dx*dx + dy*dy
}

// pickWindowWorkArea chooses the monitor work area that best matches a window:
// the one with the largest overlap, or the nearest one when the window sits
// fully outside all monitors.
func pickWindowWorkArea(window windowRect, areas []windowRect) (windowRect, bool) {
	var best windowRect
	found := false
	bestOverlap := -1
	bestDistance := 0
	for _, area := range areas {
		if area.Width <= 0 || area.Height <= 0 {
			continue
		}
		overlap := rectIntersectionArea(window, area)
		distance := rectCenterDistanceSquared(window, area)
		if !found || overlap > bestOverlap || (overlap == bestOverlap && distance < bestDistance) {
			best = area
			bestOverlap = overlap
			bestDistance = distance
			found = true
		}
	}
	return best, found
}

// keepWindowReachable adjusts a normal window's position so its top strip
// (the native title bar / header) stays inside the monitor work area and can
// be grabbed to move the window again. It returns the corrected position and
// whether it changed.
func keepWindowReachable(window windowRect, area windowRect) (int, int, bool) {
	if area.Width <= 0 || area.Height <= 0 {
		return window.X, window.Y, false
	}
	x := window.X
	y := window.Y

	// The top edge must not sit above the monitor's work area (for example
	// above the top panel or past the top of an extended monitor).
	if y < area.Y {
		y = area.Y
	}
	// At least a title-bar strip must remain above the bottom edge.
	maxY := area.Y + area.Height - visibleTitlebarHeight
	if maxY < area.Y {
		maxY = area.Y
	}
	if y > maxY {
		y = maxY
	}
	// Keep a grabbable part of the title bar horizontally inside the monitor.
	minX := area.X
	maxX := area.X + area.Width - visibleTitlebarWidth
	if maxX < area.X {
		maxX = area.X
	}
	if x < minX {
		x = minX
	}
	if x > maxX {
		x = maxX
	}
	return x, y, x != window.X || y != window.Y
}
