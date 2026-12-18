import { describe, expect, it } from "vitest";
import { hasComposerUnsavedWork } from "./composer-unsaved-work";

describe("composer unsaved work", () => {
  const empty={content:"",title:"",tags:[],details:"",media:[],noteAttachments:[],brainId:null,eventTitle:"",eventDate:"",eventTime:"",eventLocation:"",depositFields:{}};
  it("treats a non-private audience selection as unsaved work", () => {
    expect(hasComposerUnsavedWork({ ...empty, audience: "private" })).toBe(false);
    expect(hasComposerUnsavedWork({ ...empty, audience: "public" })).toBe(true);
    expect(hasComposerUnsavedWork({ ...empty, audience: "circle" })).toBe(true);
  });

  it("recognizes text, attachments, event details and typed deposits", () => {
    expect(hasComposerUnsavedWork(empty)).toBe(false);
    for (const partial of [{content:"text"},{media:["image"]},{noteAttachments:[{data:"x"}]},{brainId:"brain"},{eventDate:"2027-01-01"},{depositFields:{steps:"step"}},{pendingTag:"unfinished"},{communityId:"room"},{editPolicy:"public"}]) {
      expect(hasComposerUnsavedWork({...empty,...partial})).toBe(true);
    }
  });
});
