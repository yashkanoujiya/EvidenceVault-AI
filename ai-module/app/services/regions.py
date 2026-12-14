"""Flag spatially separated groups of matching features for human review."""
from dataclasses import dataclass

import cv2
import numpy as np


@dataclass(frozen=True)
class RegionCheck:
    supported: bool
    matches: int = 0

    @property
    def flagged(self):
        return self.matches >= 6

    def describe(self):
        if not self.supported:
            return "Too few distinct features for a repeated-region check."
        if self.flagged:
            return (f"Review repeated regions. {self.matches} distinct feature pairs fit one "
                    "geometric transform. Natural repetition can also produce this result.")
        return "No matching region met the review threshold. This does not establish authenticity."


def check_regions(data: bytes) -> RegionCheck:
    gray = cv2.imdecode(np.frombuffer(data, dtype=np.uint8), cv2.IMREAD_GRAYSCALE)
    if gray is None:
        return RegionCheck(False)
    factor = min(1.0, 1200 / max(gray.shape))
    if factor < 1:
        gray = cv2.resize(gray, None, fx=factor, fy=factor, interpolation=cv2.INTER_AREA)
    points, features = cv2.SIFT_create(nfeatures=2400).detectAndCompute(gray, None)
    if features is None or len(points) < 12:
        return RegionCheck(False)
    pairs = {}
    for _, best, other in cv2.BFMatcher().knnMatch(features, features, k=3):
        if best.distance >= 0.75 * other.distance:
            continue
        a, b = sorted((points[best.queryIdx].pt, points[best.trainIdx].pt))
        if np.hypot(a[0] - b[0], a[1] - b[1]) < 30:
            continue
        pairs[tuple(round(v / 4) for v in a + b)] = (a, b)
    if len(pairs) < 6:
        return RegionCheck(True)
    src, dst = np.array(list(pairs.values()), dtype=np.float32).transpose(1, 0, 2).copy()
    _, mask = cv2.estimateAffinePartial2D(src, dst, method=cv2.RANSAC,
                                          ransacReprojThreshold=3, maxIters=2000)
    if mask is None:
        return RegionCheck(True)
    keep = mask.ravel().astype(bool)
    # Exclude collinear matches, tiny clusters and repeated matches to one point.
    for group in (src[keep], dst[keep]):
        if len(np.unique(np.rint(group / 4), axis=0)) < 6:
            return RegionCheck(True)
        if cv2.contourArea(cv2.convexHull(group)) < 150:
            return RegionCheck(True)
    return RegionCheck(True, int(keep.sum()))
