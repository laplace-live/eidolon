// What Skydive's route shows if its page fails: nothing. Static on the route, so a chunk that fails
// to load still has it.
import { useEffect } from "react";
import { skydiveBridge } from "@/lib/desktop";

/** Nothing, and Skydive goes off: a dead island could leave its window taking every click. */
export function SkydiveError() {
  useEffect(() => {
    skydiveBridge()?.off();
  }, []);
  return null;
}
