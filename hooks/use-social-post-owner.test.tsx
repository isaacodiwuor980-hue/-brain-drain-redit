/** @vitest-environment happy-dom */
import { useEffect, act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Post } from "../lib/types";
import { ApiError } from "../lib/api-client";
const m=vi.hoisted(()=>({session:vi.fn(),putStrict:vi.fn(),get:vi.fn(),getStrict:vi.fn(),getAll:vi.fn(),create:vi.fn(),queue:vi.fn(),toast:vi.fn(),track:vi.fn(),online:true,apiEnabled:true,sharedPosts:true}));
vi.mock("../lib/db",()=>({idb:{get:m.get,getStrict:m.getStrict,getAll:m.getAll,putStrict:m.putStrict}}));
vi.mock("../lib/auth-token",()=>({getAuthSession:m.session,getAuthToken:vi.fn()}));
vi.mock("../lib/api/feed",()=>({fetchFeed:vi.fn().mockResolvedValue({posts:[],hasMore:false}),createPost:m.create,toCreatePostInput:(post:Post)=>({id:post.id}),reactToPost:vi.fn(),isApiError:()=>false}));
vi.mock("../lib/offline-sync",()=>({queueOfflineAction:m.queue}));
vi.mock("../lib/analytics",()=>({trackEvent:m.track}));
vi.mock("../lib/env",()=>({env:{get apiEnabled(){return m.apiEnabled;},features:{get sharedPosts(){return m.sharedPosts;},tsrgLive:false}}}));
vi.mock("./use-online-status",()=>({useOnlineStatus:()=>m.online ? "online" : "offline"}));
vi.mock("../auth/AuthContext",()=>({useAuth:()=>({user:{uid:"a"}})}));
vi.mock("./use-toast",()=>({useToast:()=>({toast:m.toast})}));
import { useSocial } from "./use-social";
let api:ReturnType<typeof useSocial>, client:QueryClient, root:ReturnType<typeof createRoot>, el:HTMLDivElement;
function Probe({mode="foryou"}:{mode?:"foryou"|"following"}){const value=useSocial(mode);useEffect(()=>{api=value;});return null;}
const post={id:"p",userId:"a",content:"synthetic",topicId:"t",createdAt:1,reactions:{}} as Post;
beforeEach(async()=>{
  (globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT:boolean}).IS_REACT_ACT_ENVIRONMENT=true;
  vi.clearAllMocks();m.online=true;m.apiEnabled=true;m.sharedPosts=true;m.queue.mockReturnValue(true);m.getAll.mockResolvedValue([]);m.get.mockResolvedValue({...post,localOwnerId:"a",localOnly:true});m.getStrict.mockResolvedValue({...post,localOwnerId:"a",localOnly:true});m.putStrict.mockResolvedValue(undefined);m.track.mockResolvedValue(undefined);m.create.mockResolvedValue({post});
  client=new QueryClient({defaultOptions:{queries:{retry:false},mutations:{retry:false}}});el=document.createElement("div");document.body.append(el);root=createRoot(el);
  await act(async()=>root.render(<QueryClientProvider client={client}><Probe/></QueryClientProvider>));
});
afterEach(async()=>{await act(async()=>root.unmount());client.clear();el.remove();});
describe("post sending on account change",()=>{
  it("does not show previously loaded feed results when connectivity changes to offline",async()=>{
    client.setQueryData(["posts","a","foryou",null,"cursor-v1"],{pages:[{posts:[post],hasMore:false}],pageParams:[null]});
    await act(async()=>{await client.invalidateQueries({queryKey:["posts","a","foryou",null,"cursor-v1"],refetchType:"none"});});
    m.online=false;
    await act(async()=>root.render(<QueryClientProvider client={client}><Probe/></QueryClientProvider>));
    expect(api.posts).toEqual([]);
  });
  it("holds an offline post for review without a network send",async()=>{
    m.online=false;
    await act(async()=>root.render(<QueryClientProvider client={client}><Probe/></QueryClientProvider>));
    m.session.mockResolvedValue({uid:"a",token:"token-a"});
    let outcome: Awaited<ReturnType<typeof api.addPost>> | undefined;
    await act(async()=>{outcome=await api.addPost(post);});
    expect(outcome).toEqual({status:"saved-locally",postId:"p",reason:"offline",reviewQueued:true});
    expect(m.putStrict).toHaveBeenCalled();expect(m.create).not.toHaveBeenCalled();
    expect(m.queue).toHaveBeenCalledWith("create_post",{postId:"p"},"a");
  });
  it("warns when the review entry cannot be stored",async()=>{
    m.online=false; m.queue.mockReturnValue(false);
    await act(async()=>root.render(<QueryClientProvider client={client}><Probe/></QueryClientProvider>));
    m.session.mockResolvedValue({uid:"a",token:"token-a"});
    let outcome: Awaited<ReturnType<typeof api.addPost>> | undefined;
    await act(async()=>{outcome=await api.addPost(post);});
    expect(outcome).toEqual({status:"saved-locally",postId:"p",reason:"offline",reviewQueued:false});
    expect(m.create).not.toHaveBeenCalled();
  });
  it("holds the post if connectivity drops while the session is rechecked",async()=>{
    const status=vi.spyOn(navigator,"onLine","get").mockReturnValue(true);
    try {
      m.session.mockResolvedValueOnce({uid:"a",token:"token-a"}).mockImplementationOnce(async()=>{
        status.mockReturnValue(false); return {uid:"a",token:"token-a"};
      });
      let outcome: Awaited<ReturnType<typeof api.addPost>> | undefined;
      await act(async()=>{outcome=await api.addPost(post);});
      expect(outcome).toEqual({status:"saved-locally",postId:"p",reason:"offline",reviewQueued:true});
      expect(m.create).not.toHaveBeenCalled();expect(m.queue).toHaveBeenCalledWith("create_post",{postId:"p"},"a");
    } finally {status.mockRestore();}
  });
  it("retains locally but does not send or transfer to an account that differs from the post owner",async()=>{
    m.session.mockResolvedValue({uid:"b",token:"token-b"});
    let outcome: Awaited<ReturnType<typeof api.addPost>> | undefined;
    await act(async()=>{outcome=await api.addPost(post);});
    expect(outcome).toEqual({status:"needs-review",postId:"p",reason:"identity-changed",reviewQueued:false});
    expect(m.putStrict).toHaveBeenCalled();expect(m.create).not.toHaveBeenCalled();expect(m.queue).not.toHaveBeenCalled();
    expect(JSON.stringify(client.getQueryData(["posts","a","foryou",null,"cursor-v1"]))).not.toContain("synthetic");
  });
  it("does not send if the account switches between session checks",async()=>{
    m.session.mockResolvedValueOnce({uid:"a",token:"token-a"}).mockResolvedValueOnce({uid:"b",token:"token-b"});
    let outcome: Awaited<ReturnType<typeof api.addPost>> | undefined;
    await act(async()=>{outcome=await api.addPost(post);});
    expect(outcome).toEqual({status:"needs-review",postId:"p",reason:"identity-changed",reviewQueued:false});
    expect(m.create).not.toHaveBeenCalled();expect(m.queue).not.toHaveBeenCalled();
  });
  it("retains an uncertain failed send under the original owner, without replay",async()=>{
    m.session.mockResolvedValue({uid:"a",token:"token-a"});
    m.create.mockRejectedValueOnce(new Error("lost response"));
    let outcome: Awaited<ReturnType<typeof api.addPost>> | undefined;
    await act(async()=>{outcome=await api.addPost(post);});
    expect(outcome).toEqual({status:"needs-review",postId:"p",reason:"publication-unconfirmed",reviewQueued:true});
    expect(m.create).toHaveBeenCalledTimes(1);
    expect(m.queue).toHaveBeenCalledWith("create_post",{postId:"p"},"a");
  });
  it("reports the disabled shared-post gate as a local-only save",async()=>{
    m.sharedPosts=false;
    m.session.mockResolvedValue({uid:"a",token:"token-a"});
    let outcome: Awaited<ReturnType<typeof api.addPost>> | undefined;
    await act(async()=>{outcome=await api.addPost(post);});
    expect(outcome).toEqual({status:"saved-locally",postId:"p",reason:"shared-posts-disabled",reviewQueued:true});
    expect(m.create).not.toHaveBeenCalled();
    expect(m.queue).toHaveBeenCalledWith("create_post",{postId:"p"},"a");
  });
  it("shows only explicitly device-only posts owned by the active account, including offline",async()=>{
    m.apiEnabled=true;m.sharedPosts=false;m.online=false;
    const owned={...post,id:"owned",localOwnerId:"a",localOnly:true};
    const other={...post,id:"other",localOwnerId:"b",localOnly:true};
    const legacy={...post,id:"legacy",localOwnerId:"a"};
    const published={...post,id:"published",localOwnerId:"a",localOnly:false};
    m.getAll.mockResolvedValue([owned,other,legacy,published,{...post,id:"unowned",localOnly:true}]);
    client.clear();
    await act(async()=>root.render(<QueryClientProvider client={client}><Probe/></QueryClientProvider>));
    await vi.waitFor(()=>expect(api.posts.map(item=>item.id)).toEqual(["owned"]));
    expect(api.posts[0].localOnly).toBe(true);
    expect(m.create).not.toHaveBeenCalled();
  });
  it("keeps local-only drafts out of the Following feed",async()=>{
    m.apiEnabled=false;m.online=false;
    m.getAll.mockResolvedValue([{...post,id:"owned",localOwnerId:"a",localOnly:true}]);
    client.clear();
    await act(async()=>root.render(<QueryClientProvider client={client}><Probe mode="following"/></QueryClientProvider>));
    await vi.waitFor(()=>expect(api.posts).toEqual([]));
  });
  it("refreshes the local feed after saving a device-only post",async()=>{
    m.apiEnabled=false;m.online=false;
    m.getAll.mockResolvedValue([]);
    m.putStrict.mockImplementation(async(_store:string,value:Post)=>{
      m.getAll.mockResolvedValue([{...value,localOnly:true}]);
    });
    client.clear();
    await act(async () => {
      root.render(<QueryClientProvider client={client}><Probe/></QueryClientProvider>);
      await vi.waitFor(() => expect(api.posts).toEqual([]));
    });
    let outcome: Awaited<ReturnType<typeof api.addPost>> | undefined;
    await act(async () => {
      outcome = await api.addPost(post);
      await vi.waitFor(() => expect(api.posts.map(item => item.id)).toContain("p"));
    });
    expect(outcome).toEqual({status:"saved-locally",postId:"p",reason:"local-only-build",reviewQueued:false});
    expect(api.posts.find(item=>item.id==="p")?.localOnly).toBe(true);
  });
  it("reports an explicitly local-only build without querying auth or the API",async()=>{
    m.apiEnabled=false;
    let outcome: Awaited<ReturnType<typeof api.addPost>> | undefined;
    await act(async()=>{outcome=await api.addPost(post);});
    expect(outcome).toEqual({status:"saved-locally",postId:"p",reason:"local-only-build",reviewQueued:false});
    expect(m.session).not.toHaveBeenCalled();
    expect(m.create).not.toHaveBeenCalled();
  });
  it("treats an API feature-gate rejection as not submitted",async()=>{
    m.session.mockResolvedValue({uid:"a",token:"token-a"});
    m.create.mockRejectedValueOnce(new ApiError("Shared posts are disabled",404,{code:"FEATURE_DISABLED"}));
    let outcome: Awaited<ReturnType<typeof api.addPost>> | undefined;
    await act(async()=>{outcome=await api.addPost(post);});
    expect(outcome).toEqual({status:"saved-locally",postId:"p",reason:"server-rejected",reviewQueued:true});
    expect(m.create).toHaveBeenCalledTimes(1);
  });
  it("treats a server error as an unknown outcome that must be checked",async()=>{
    m.session.mockResolvedValue({uid:"a",token:"token-a"});
    m.create.mockRejectedValueOnce(new ApiError("Upstream unavailable",503));
    let outcome: Awaited<ReturnType<typeof api.addPost>> | undefined;
    await act(async()=>{outcome=await api.addPost(post);});
    expect(outcome).toEqual({status:"needs-review",postId:"p",reason:"publication-unconfirmed",reviewQueued:true});
    expect(m.queue).toHaveBeenCalledWith("create_post",{postId:"p"},"a");
  });
  it("does not send if local storage fails",async()=>{
    m.putStrict.mockRejectedValueOnce(new Error("quota"));
    await act(async()=>{await expect(api.addPost(post)).rejects.toThrow("quota");});
    expect(m.create).not.toHaveBeenCalled();expect(m.queue).not.toHaveBeenCalled();
  });
  it("preserves an image post for review without sending unverified media",async()=>{
    m.session.mockResolvedValue({uid:"a",token:"token-a"});
    const withImage={...post,mediaUrls:["data:image/png;base64,c3ludGhldGlj"]};
    let outcome: Awaited<ReturnType<typeof api.addPost>> | undefined;
    await act(async()=>{outcome=await api.addPost(withImage);});
    expect(outcome).toEqual({status:"saved-locally",postId:"p",reason:"unsupported-content",reviewQueued:true});
    expect(m.putStrict).toHaveBeenCalledWith("posts",{...withImage,localOwnerId:"a",localOnly:true});
    expect(m.create).not.toHaveBeenCalled();
    expect(m.queue).toHaveBeenCalledWith("create_post",{postId:"p"},"a");
  });
  it("does not silently omit unsupported note attachments",async()=>{
    m.session.mockResolvedValue({uid:"a",token:"token-a"});
    const note={...post,postType:"note" as const,noteAttachments:[{type:"text" as const,data:"synthetic"}]};
    let outcome: Awaited<ReturnType<typeof api.addPost>> | undefined;
    await act(async()=>{outcome=await api.addPost(note);});
    expect(outcome).toEqual({status:"saved-locally",postId:"p",reason:"unsupported-content",reviewQueued:true});
    expect(m.putStrict).toHaveBeenCalledWith("posts",{...note,localOwnerId:"a",localOnly:true});
    expect(m.create).not.toHaveBeenCalled();
    expect(m.queue).toHaveBeenCalledWith("create_post",{postId:"p"},"a");
  });
  it("retains a structured Room deposit without dropping fields on cloud send",async()=>{
    m.session.mockResolvedValue({uid:"a",token:"token-a"});
    const deposit={...post,depositType:"procedure" as const,depositFields:{steps:"synthetic steps"}};
    let outcome: Awaited<ReturnType<typeof api.addPost>> | undefined;
    await act(async()=>{outcome=await api.addPost(deposit);});
    expect(outcome).toEqual({status:"saved-locally",postId:"p",reason:"unsupported-content",reviewQueued:true});
    expect(m.putStrict).toHaveBeenCalledWith("posts",{...deposit,localOwnerId:"a",localOnly:true});
    expect(m.create).not.toHaveBeenCalled();
    expect(m.queue).toHaveBeenCalledWith("create_post",{postId:"p"},"a");
  });
  it.each([
    { title:"synthetic title" },
    { postType:"question" as const, questionDetails:"synthetic details" },
    { postType:"answer" as const, answeredPostId:"question" },
    { communityId:"room" },
    { roomId:"room" },
    { editPolicy:"public" as const },
    { event:{title:"event",startsAt:1,communityId:"room"} },
  ])("does not publish a partial or potentially mis-scoped post: %o",async(fields)=>{
    m.session.mockResolvedValue({uid:"a",token:"token-a"});
    const full={...post,...fields};
    let outcome: Awaited<ReturnType<typeof api.addPost>> | undefined;
    await act(async()=>{outcome=await api.addPost(full);});
    expect(outcome).toEqual({status:"saved-locally",postId:"p",reason:"unsupported-content",reviewQueued:true});
    expect(m.putStrict).toHaveBeenCalledWith("posts",{...full,localOwnerId:"a",localOnly:true});
    expect(m.create).not.toHaveBeenCalled();
    expect(m.queue).toHaveBeenCalledWith("create_post",{postId:"p"},"a");
  });
  it("clears localOnly only after the server confirms the matching post and preserves concurrent local edits",async()=>{
    m.session.mockResolvedValue({uid:"a",token:"token-a"});
    m.create.mockResolvedValue({post});
    m.getStrict.mockResolvedValue({...post,content:"latest local edit",localOwnerId:"a",localOnly:true});
    await act(async()=>{await api.addPost(post);});
    expect(m.putStrict).toHaveBeenNthCalledWith(1,"posts",{...post,localOwnerId:"a",localOnly:true});
    expect(m.putStrict).toHaveBeenNthCalledWith(2,"posts",{...post,content:"latest local edit",localOwnerId:"a",localOnly:false});
  });

  it("keeps a post device-only when the API does not confirm the matching post ID",async()=>{
    m.session.mockResolvedValue({uid:"a",token:"token-a"});
    m.create.mockResolvedValue({post:{...post,id:"different-id"}});
    await act(async()=>{await api.addPost(post);});
    expect(m.putStrict).toHaveBeenCalledTimes(1);
    expect(m.putStrict).toHaveBeenCalledWith("posts",{...post,localOwnerId:"a",localOnly:true});
    expect(m.getStrict).not.toHaveBeenCalled();
    expect(m.queue).toHaveBeenCalledWith("create_post",{postId:"p"},"a");
    expect(m.toast).toHaveBeenCalledWith(expect.objectContaining({title:"Post not published"}));
  });

  it("keeps the device-only marker when publication throws",async()=>{
    m.session.mockResolvedValue({uid:"a",token:"token-a"});
    m.create.mockRejectedValueOnce(new Error("lost response"));
    await act(async()=>{await api.addPost(post);});
    expect(m.putStrict).toHaveBeenCalledTimes(1);
    expect(m.putStrict).toHaveBeenCalledWith("posts",{...post,localOwnerId:"a",localOnly:true});
  });

  it("sends only when both checks match the post owner",async()=>{
    m.session.mockResolvedValue({uid:"a",token:"token-a"});
    let outcome: Awaited<ReturnType<typeof api.addPost>> | undefined;
    await act(async()=>{outcome=await api.addPost(post);});
    expect(outcome).toEqual({status:"published",postId:"p"});
    expect(m.create).toHaveBeenCalledWith({id:"p"},"token-a");
    expect(m.putStrict).toHaveBeenCalledWith("posts",expect.objectContaining({id:"p",localOwnerId:"a",localOnly:false}));
  });

  it("dispatches LOCAL_POSTS_CHANGED_EVENT when a post is saved locally",async()=>{
    m.session.mockResolvedValue({uid:"a",token:"token-a"});
    const events: Array<{ownerId?:string;action?:string;source?:string}> = [];
    const listener = (e: Event) => {
      events.push((e as CustomEvent<{ownerId?:string;action?:string;source?:string}>).detail);
    };
    window.addEventListener("bd:local-posts-changed", listener);
    try {
      await act(async()=>{await api.addPost(post);});
      expect(events).toContainEqual({ownerId:"a",action:"created",source:"use-social"});
    } finally {
      window.removeEventListener("bd:local-posts-changed", listener);
    }
  });
});
