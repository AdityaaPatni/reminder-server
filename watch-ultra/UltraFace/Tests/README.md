# Geometry verification

`EdgeScaleGeometryTest.swift` carries a verbatim copy of the perimeter-walk
from `../Sources/EdgeScale.swift`, with local stand-ins for `CGPoint` /
`CGVector`, so it can be compiled and run on Linux where SwiftUI does not
exist. It exists because this code was written without a Mac, and the
perimeter walk is the one part complex enough to be wrong in a way that
eyeballing would not catch.

It asserts, for every tick at every real watch resolution, that:

1. the tick's origin lies exactly on the rounded-rect outline, and
2. its normal is unit length and points inward.

Run it with any Swift toolchain:

```
swiftc -O EdgeScaleGeometryTest.swift -o geotest && ./geotest
```

Last result: 868 ticks across 7 screen sizes, 0 gaps, worst outline
deviation 4.3e-14 pt, worst normal error 6.7e-16. `GEOMETRY OK`.

If you change the rounded-rect walk in `EdgeScale.swift`, copy the change
here and re-run.
