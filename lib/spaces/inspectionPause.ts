type Offer = {disposition:string; next?:string};

/** Apply a current acquisition pause to new work only. A historical camera
 * or published drawing remains inspectable. Never edit a deal from this test. */
export function inspectionPaused(offer?:Offer, unavailable=false) {
  if (unavailable || ["Watch availability","Hold"].includes(offer?.disposition ?? "")) return true;
  // A site can remain shortlisted while the register explicitly instructs
  // reviewers to wait for the seller. References to an older pause don't count.
  const instruction=offer?.next?.trim() ?? "";
  return /^(?:(?:retain|keep|maintain) (?:the )?(?:pause|hold)|hold|pause|wait) (?:pending|until|for) (?:the )?(?:seller|owner) (?:to )?(?:reopen(?:s|ing)?|resume(?:s)?|reengage(?:s)?)\b/i.test(instruction);
}
