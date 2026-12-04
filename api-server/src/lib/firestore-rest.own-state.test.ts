import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("./config",()=>({config:{firebase:{projectId:"demo-project",firestoreDatabaseId:"demo-database"}}}));
import { deleteFirestoreDocument, getFirestoreDocument } from "./firestore-rest";

const fetchMock=vi.fn<typeof fetch>();
afterEach(()=>{vi.unstubAllGlobals();fetchMock.mockReset();});

describe("Firestore document own-state transport",()=>{
  it("reads an exact document with the caller's Firebase token",async()=>{
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      name:"projects/demo-project/databases/demo-database/documents/posts/post-1/reactions/user-1",
      fields:{tier:{stringValue:"house"},weight:{integerValue:"3"}},
    }),{status:200,headers:{"content-type":"application/json"}}));
    vi.stubGlobal("fetch",fetchMock);
    const row=await getFirestoreDocument<{tier:string;weight:number}>("posts/post-1/reactions/user-1","token");
    expect(row).toEqual({id:"user-1",data:{tier:"house",weight:3}});
    expect(fetchMock).toHaveBeenCalledWith(
      "https://firestore.googleapis.com/v1/projects/demo-project/databases/demo-database/documents/posts/post-1/reactions/user-1",
      expect.objectContaining({method:"GET",headers:expect.objectContaining({Authorization:"Bearer token"})}),
    );
  });

  it("deletes an exact document with the caller's Firebase token",async()=>{
    fetchMock.mockResolvedValueOnce(new Response(null,{status:204}));
    vi.stubGlobal("fetch",fetchMock);
    await deleteFirestoreDocument("posts/post-1/reactions/user-1","token");
    expect(fetchMock).toHaveBeenCalledWith(
      "https://firestore.googleapis.com/v1/projects/demo-project/databases/demo-database/documents/posts/post-1/reactions/user-1",
      expect.objectContaining({method:"DELETE",headers:expect.objectContaining({Authorization:"Bearer token"})}),
    );
  });
});
