-- Cover foreign-key lookups and parent-row deletes. These indexes were
-- confirmed missing by the Supabase performance advisor on staging.
CREATE INDEX IF NOT EXISTS idx_brain_nodes_if_false_node_id_fk ON public.brain_nodes(if_false_node_id);
CREATE INDEX IF NOT EXISTS idx_brain_nodes_if_true_node_id_fk ON public.brain_nodes(if_true_node_id);
CREATE INDEX IF NOT EXISTS idx_check_ins_user_id_fk ON public.check_ins(user_id);
CREATE INDEX IF NOT EXISTS idx_comments_user_id_fk ON public.comments(user_id);
CREATE INDEX IF NOT EXISTS idx_community_members_user_id_fk ON public.community_members(user_id);
CREATE INDEX IF NOT EXISTS idx_conversation_participants_user_id_fk ON public.conversation_participants(user_id);
CREATE INDEX IF NOT EXISTS idx_experts_reviewed_by_fk ON public.experts(reviewed_by);
CREATE INDEX IF NOT EXISTS idx_mentors_topic_id_fk ON public.mentors(topic_id);
CREATE INDEX IF NOT EXISTS idx_messages_sender_id_fk ON public.messages(sender_id);
CREATE INDEX IF NOT EXISTS idx_pathways_author_id_fk ON public.pathways(author_id);
CREATE INDEX IF NOT EXISTS idx_pathways_forked_from_id_fk ON public.pathways(forked_from_id);
CREATE INDEX IF NOT EXISTS idx_posts_brain_id_fk ON public.posts(brain_id);
CREATE INDEX IF NOT EXISTS idx_recall_events_topic_id_fk ON public.recall_events(topic_id);
CREATE INDEX IF NOT EXISTS idx_tiered_post_votes_user_id_fk ON public.tiered_post_votes(user_id);
CREATE INDEX IF NOT EXISTS idx_topic_authority_grants_reviewer_id_fk ON public.topic_authority_grants(reviewer_id);
CREATE INDEX IF NOT EXISTS idx_topic_authority_grants_topic_id_fk ON public.topic_authority_grants(topic_id);
CREATE INDEX IF NOT EXISTS idx_topic_followers_user_id_fk ON public.topic_followers(user_id);
