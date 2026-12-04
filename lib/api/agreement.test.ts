import { afterEach, describe, expect, it, vi } from "vitest";
const apiMock=vi.hoisted(()=>({get:vi.fn(),post:vi.fn(),request:vi.fn()}));
vi.mock("../api-client",()=>({api:apiMock}));
import {getMyAgreement,removeMyAgreement,setMyAgreement} from "./agreement";
afterEach(()=>vi.clearAllMocks());

describe("private weighted agreement client",()=>{
  it("reads only the current user's post position without caching",async()=>{
    apiMock.get.mockResolvedValue({reaction:{direction:"agree",tier:"house",weight:3,createdAt:12}});
    const result=await getMyAgreement({type:"post",postId:"post-1"},"token");
    expect(result?.weight).toBe(3);
    expect(apiMock.get).toHaveBeenCalledWith("/api/posts/post-1/agreement",expect.objectContaining({
      cache:"no-store",retries:0,headers:{Authorization:"Bearer token"}
    }));
  });

  it("uses the comment-specific endpoint and exposes only a single own position",async()=>{
    apiMock.get.mockResolvedValue({reaction:null});
    await expect(getMyAgreement({type:"comment",postId:"post-1",commentId:"comment-1"},"token")).resolves.toBeNull();
    expect(apiMock.get.mock.calls[0][0]).toBe("/api/posts/post-1/comments/comment-1/agreement");
  });

  it("creates a chosen tier without automatic retries",async()=>{
    apiMock.post.mockResolvedValue({reaction:{direction:"disagree",tier:"life",weight:4,createdAt:12}});
    await setMyAgreement({type:"post",postId:"post-1"},{direction:"disagree",tier:"life"},"token");
    expect(apiMock.post).toHaveBeenCalledWith(
      "/api/posts/post-1/agreement",
      {direction:"disagree",tier:"life"},
      expect.objectContaining({retries:0,headers:{Authorization:"Bearer token"}}),
    );
  });

  it("removes the existing position as a separate operation",async()=>{
    apiMock.request.mockResolvedValue({removed:true});
    await expect(removeMyAgreement({type:"comment",postId:"post-1",commentId:"comment-1"},"token")).resolves.toBe(true);
    expect(apiMock.request).toHaveBeenCalledWith(
      "/api/posts/post-1/comments/comment-1/agreement",
      expect.objectContaining({method:"DELETE",retries:0}),
    );
  });
});
