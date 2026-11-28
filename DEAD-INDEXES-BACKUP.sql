-- 1597 MB  scans=0
DROP INDEX csf_story_city_idx;
CREATE INDEX csf_story_city_idx ON public.city_story_features USING btree (story_id, city_id);

-- 1243 MB  scans=0
DROP INDEX nn_article_embeddings_hnsw_idx;
CREATE INDEX nn_article_embeddings_hnsw_idx ON public.nn_article_embeddings USING hnsw (vector vector_cosine_ops);

-- 839 MB  scans=0
DROP INDEX idx_story_links_country;
CREATE INDEX idx_story_links_country ON public.news_story_links USING btree (country_code);

-- 747 MB  scans=0
DROP INDEX csf_relevance_idx;
CREATE INDEX csf_relevance_idx ON public.city_story_features USING btree (relevance_score DESC);

-- 197 MB  scans=0
DROP INDEX idx_article_facts_word_freq;
CREATE INDEX idx_article_facts_word_freq ON public.article_facts USING gin (word_freq);

-- 137 MB  scans=0
DROP INDEX idx_ep_event;
CREATE INDEX idx_ep_event ON public.news_event_propagation USING btree (event_id);

-- 103 MB  scans=0
DROP INDEX idx_news_events_fts_active;
CREATE INDEX idx_news_events_fts_active ON public.news_events USING gin (fts) WHERE (status = 'active'::text);

-- 103 MB  scans=0
DROP INDEX idx_news_events_fts;
CREATE INDEX idx_news_events_fts ON public.news_events USING gin (fts);

-- 81 MB  scans=0
DROP INDEX idx_location_terms_entropy;
CREATE INDEX idx_location_terms_entropy ON public.news_location_terms USING btree (entropy DESC);

-- 57 MB  scans=0
DROP INDEX news_location_views_location_idx;
CREATE INDEX news_location_views_location_idx ON public.news_location_views USING btree (center_lat, center_lng);

-- 34 MB  scans=0
DROP INDEX idx_news_events_status_updated;
CREATE INDEX idx_news_events_status_updated ON public.news_events USING btree (updated_at DESC, id DESC) WHERE (status = 'active'::text);

-- 34 MB  scans=0
DROP INDEX nn_event_pair_predictions_score_idx;
CREATE INDEX nn_event_pair_predictions_score_idx ON public.nn_event_pair_predictions USING btree (model_version, score DESC);

-- 32 MB  scans=0
DROP INDEX idx_location_terms_term;
CREATE INDEX idx_location_terms_term ON public.news_location_terms USING btree (term);

-- 27 MB  scans=0
DROP INDEX idx_news_articles_auto_categorized;
CREATE INDEX idx_news_articles_auto_categorized ON public.news_articles USING btree (auto_categorized_at) WHERE (auto_categorized_at IS NOT NULL);

-- 18 MB  scans=0
DROP INDEX idx_source_keywords_lookup;
CREATE INDEX idx_source_keywords_lookup ON public.news_source_keywords USING gin (keyword gin_trgm_ops);

-- 14 MB  scans=0
DROP INDEX idx_event_stats_burst;
CREATE INDEX idx_event_stats_burst ON public.news_event_stats USING btree (burst_score DESC);

-- 13 MB  scans=0
DROP INDEX news_fetch_decisions_cycle_idx;
CREATE INDEX news_fetch_decisions_cycle_idx ON public.news_fetch_decisions USING btree (cycle_id);

-- 13 MB  scans=0
DROP INDEX idx_event_stats_velocity;
CREATE INDEX idx_event_stats_velocity ON public.news_event_stats USING btree (velocity_24h DESC);

-- 13 MB  scans=0
DROP INDEX news_location_views_type_idx;
CREATE INDEX news_location_views_type_idx ON public.news_location_views USING btree (view_type, created_at DESC);

-- 12 MB  scans=0
DROP INDEX news_location_views_country_idx;
CREATE INDEX news_location_views_country_idx ON public.news_location_views USING btree (country_code, created_at DESC);

-- 12 MB  scans=0
DROP INDEX idx_metrics_endpoint;
CREATE INDEX idx_metrics_endpoint ON public.news_performance_metrics USING btree (endpoint);

-- 10112 kB  scans=0
DROP INDEX idx_article_facts_entities;
CREATE INDEX idx_article_facts_entities ON public.article_facts USING gin (entities);

-- 9680 kB  scans=0
DROP INDEX news_article_cities_primary_idx;
CREATE INDEX news_article_cities_primary_idx ON public.news_article_cities USING btree (is_primary) WHERE (is_primary = true);

-- 8952 kB  scans=0
DROP INDEX idx_nn_prediction_cache_ranking_article;
CREATE INDEX idx_nn_prediction_cache_ranking_article ON public.nn_prediction_cache USING btree (entity_id, predicted_at DESC) WHERE ((model_name = 'ranking'::text) AND (entity_type = 'article'::text));

-- 8152 kB  scans=0
DROP INDEX nn_training_features_dataset_idx;
CREATE INDEX nn_training_features_dataset_idx ON public.nn_training_features USING btree (dataset_hash);

-- 7976 kB  scans=0
DROP INDEX news_coverage_gaps_status_idx;
CREATE INDEX news_coverage_gaps_status_idx ON public.news_coverage_gaps USING btree (status, gap_score DESC);

-- 7608 kB  scans=0
DROP INDEX idx_term_pairs_pmi;
CREATE INDEX idx_term_pairs_pmi ON public.news_term_pairs USING btree (pmi DESC);

-- 6384 kB  scans=0
DROP INDEX news_geo_interest_grid_idx;
CREATE INDEX news_geo_interest_grid_idx ON public.news_geo_interest USING btree (grid_lat, grid_lng);

-- 5296 kB  scans=0
DROP INDEX news_locations_geom_geom_gix;
CREATE INDEX news_locations_geom_geom_gix ON public.news_locations USING btree (((geom)::geometry));

-- 4304 kB  scans=0
DROP INDEX csr_confidence_idx;
CREATE INDEX csr_confidence_idx ON public.city_story_relationships USING btree (confidence DESC);

-- 3200 kB  scans=0
DROP INDEX news_geo_interest_score_idx;
CREATE INDEX news_geo_interest_score_idx ON public.news_geo_interest USING btree (interest_score DESC);

-- 2376 kB  scans=0
DROP INDEX news_interactions_geo_idx;
CREATE INDEX news_interactions_geo_idx ON public.news_interactions USING btree (user_country, created_at DESC);

-- 2240 kB  scans=0
DROP INDEX idx_term_pairs_terms;
CREATE INDEX idx_term_pairs_terms ON public.news_term_pairs USING btree (term1, term2);

-- 2200 kB  scans=0
DROP INDEX csl_label_idx;
CREATE INDEX csl_label_idx ON public.city_story_labels USING btree (label);

-- 2192 kB  scans=0
DROP INDEX idx_ai_cache_lru;
CREATE INDEX idx_ai_cache_lru ON public.ai_cache USING btree (last_used_at, use_count);

-- 1480 kB  scans=0
DROP INDEX csr_city_idx;
CREATE INDEX csr_city_idx ON public.city_story_relationships USING btree (city_id);

-- 1336 kB  scans=0
DROP INDEX idx_news_interactions_article_created;
CREATE INDEX idx_news_interactions_article_created ON public.news_interactions USING btree (article_id, created_at DESC);

-- 1216 kB  scans=0
DROP INDEX news_entities_type_idx;
CREATE INDEX news_entities_type_idx ON public.news_entities USING btree (type);

-- 1120 kB  scans=0
DROP INDEX nn_article_leaderboard_live_country_idx;
CREATE INDEX nn_article_leaderboard_live_country_idx ON public.nn_article_leaderboard_live USING btree (event_country, blended_score DESC) WHERE (event_country IS NOT NULL);

-- 1096 kB  scans=0
DROP INDEX news_geo_interest_window_start_idx;
CREATE INDEX news_geo_interest_window_start_idx ON public.news_geo_interest USING btree (window_start);

-- 968 kB  scans=0
DROP INDEX idx_search_emb_cache;
CREATE INDEX idx_search_emb_cache ON public.search_embeddings_cache USING ivfflat (embedding vector_cosine_ops) WITH (lists='100');

-- 864 kB  scans=0
DROP INDEX idx_xyzo_entities_label_trgm;
CREATE INDEX idx_xyzo_entities_label_trgm ON public.xyzo_entities USING gin (label_en gin_trgm_ops);

-- 808 kB  scans=0
DROP INDEX news_interactions_client_ts_idx;
CREATE INDEX news_interactions_client_ts_idx ON public.news_interactions USING btree (client_ts DESC);

-- 744 kB  scans=0
DROP INDEX news_extraction_feedback_cycle_idx;
CREATE INDEX news_extraction_feedback_cycle_idx ON public.news_extraction_feedback USING btree (cycle_id);

-- 592 kB  scans=0
DROP INDEX news_extraction_feedback_issues_idx;
CREATE INDEX news_extraction_feedback_issues_idx ON public.news_extraction_feedback USING gin (issues);

-- 480 kB  scans=0
DROP INDEX news_sources_claim_idx;
CREATE INDEX news_sources_claim_idx ON public.news_sources USING btree (last_polled_at NULLS FIRST, id) WHERE ((active = true) AND (deleted_at IS NULL) AND (fetch_in_progress = false));

-- 384 kB  scans=0
DROP INDEX cen_orgs_idx;
CREATE INDEX cen_orgs_idx ON public.city_entity_neighborhoods USING gin (organizations);

-- 312 kB  scans=0
DROP INDEX idx_gazetteer_label;
CREATE INDEX idx_gazetteer_label ON public.gazetteer USING gin (label gin_trgm_ops);

-- 232 kB  scans=0
DROP INDEX idx_xyzo_entities_importance;
CREATE INDEX idx_xyzo_entities_importance ON public.xyzo_entities USING btree (importance_score DESC);

-- 224 kB  scans=0
DROP INDEX nn_hot_topics_region_idx;
CREATE INDEX nn_hot_topics_region_idx ON public.nn_hot_topics USING btree (region, rank);

-- 200 kB  scans=0
DROP INDEX cen_universities_idx;
CREATE INDEX cen_universities_idx ON public.city_entity_neighborhoods USING gin (universities);

-- 176 kB  scans=0
DROP INDEX csr_related_idx;
CREATE INDEX csr_related_idx ON public.city_story_relationships USING btree (is_related_city) WHERE is_related_city;

-- 176 kB  scans=0
DROP INDEX csr_primary_idx;
CREATE INDEX csr_primary_idx ON public.city_story_relationships USING btree (is_primary_city) WHERE is_primary_city;

-- 152 kB  scans=0
DROP INDEX idx_journey_session;
CREATE INDEX idx_journey_session ON public.search_journey_events USING btree (session_id, created_at);

-- 112 kB  scans=0
DROP INDEX nn_user_corrections_unused_idx;
CREATE INDEX nn_user_corrections_unused_idx ON public.nn_user_corrections USING btree (model_name, created_at DESC) WHERE (used_in_training = false);

-- 112 kB  scans=0
DROP INDEX cen_landmarks_idx;
CREATE INDEX cen_landmarks_idx ON public.city_entity_neighborhoods USING gin (landmarks);

-- 88 kB  scans=0
DROP INDEX idx_aa_author;
CREATE INDEX idx_aa_author ON public.news_article_authors USING gin (lower(author_name) gin_trgm_ops);

-- 80 kB  scans=0
DROP INDEX idx_gazetteer_geom;
CREATE INDEX idx_gazetteer_geom ON public.gazetteer USING gist (geom);

-- 72 kB  scans=0
DROP INDEX idx_pins_title_trgm;
CREATE INDEX idx_pins_title_trgm ON public.pins USING gin (title gin_trgm_ops);

-- 72 kB  scans=0
DROP INDEX idx_kg_dim;
CREATE INDEX idx_kg_dim ON public.news_event_knowledge_gaps USING btree (dimension);

-- 64 kB  scans=0
DROP INDEX idx_city_value_region;
CREATE INDEX idx_city_value_region ON public.city_value USING btree (region);

-- 64 kB  scans=0
DROP INDEX idx_kg_status;
CREATE INDEX idx_kg_status ON public.news_event_knowledge_gaps USING btree (status);

-- 56 kB  scans=0
DROP INDEX idx_journalists_name;
CREATE INDEX idx_journalists_name ON public.news_journalists USING gin (canonical_name gin_trgm_ops);

-- 56 kB  scans=0
DROP INDEX pins_location_geom_gix;
CREATE INDEX pins_location_geom_gix ON public.pins USING btree (((location)::geometry));

-- 56 kB  scans=0
DROP INDEX photo_sources_domain_idx;
CREATE INDEX photo_sources_domain_idx ON public.photo_sources USING btree (domain);

-- 56 kB  scans=0
DROP INDEX cadence_runs_status_idx;
CREATE INDEX cadence_runs_status_idx ON public.cadence_runs USING btree (status, started_at DESC);

-- 56 kB  scans=0
DROP INDEX video_items_fetched_idx;
CREATE INDEX video_items_fetched_idx ON public.video_items USING btree (fetched_at DESC);

-- 48 kB  scans=0
DROP INDEX nn_user_corrections_location_idx;
CREATE INDEX nn_user_corrections_location_idx ON public.nn_user_corrections USING btree (corrected_country, correction_type, created_at DESC) WHERE (correction_type = ANY (ARRAY['location_confirm'::text, 'location_move'::text, 'location_reject'::text]));

-- 48 kB  scans=0
DROP INDEX idx_failures_query;
CREATE INDEX idx_failures_query ON public.search_failures USING gin (query gin_trgm_ops);

-- 48 kB  scans=0
DROP INDEX idx_gazetteer_aliases;
CREATE INDEX idx_gazetteer_aliases ON public.gazetteer USING gin (aliases);

-- 48 kB  scans=0
DROP INDEX news_user_locations_coords_idx;
CREATE INDEX news_user_locations_coords_idx ON public.news_user_locations USING btree (active_lat, active_lng);

-- 48 kB  scans=0
DROP INDEX upcoming_events_fts_idx;
CREATE INDEX upcoming_events_fts_idx ON public.upcoming_events USING gin (to_tsvector('english'::regconfig, ((((COALESCE(title, ''::text) || ' '::text) || COALESCE(description, ''::text)) || ' '::text) || COALESCE(city, ''::text))));

-- 40 kB  scans=0
DROP INDEX news_source_rankings_score_idx;
CREATE INDEX news_source_rankings_score_idx ON public.news_source_rankings USING btree (overall_score DESC);

-- 40 kB  scans=0
DROP INDEX idx_pins_status_pub_coalesce;
CREATE INDEX idx_pins_status_pub_coalesce ON public.pins USING btree (status, COALESCE(published_at, created_at) DESC, id DESC);

-- 40 kB  scans=0
DROP INDEX idx_xyzo_rel_object;
CREATE INDEX idx_xyzo_rel_object ON public.xyzo_entity_relationships USING btree (object_qid) WHERE (object_qid IS NOT NULL);

-- 40 kB  scans=0
DROP INDEX cadence_runs_started_idx;
CREATE INDEX cadence_runs_started_idx ON public.cadence_runs USING btree (started_at DESC);

-- 32 kB  scans=0
DROP INDEX audio_shows_categories_idx;
CREATE INDEX audio_shows_categories_idx ON public.audio_shows USING gin (categories);

-- 32 kB  scans=0
DROP INDEX idx_pins_fts;
CREATE INDEX idx_pins_fts ON public.pins USING gin (fts);

-- 32 kB  scans=0
DROP INDEX video_channels_categories_idx;
CREATE INDEX video_channels_categories_idx ON public.video_channels USING gin (categories);

-- 24 kB  scans=0
DROP INDEX pins_location_gix;
CREATE INDEX pins_location_gix ON public.pins USING gist (location);

-- 24 kB  scans=0
DROP INDEX pins_fts_idx;
CREATE INDEX pins_fts_idx ON public.pins USING gin (fts);

-- 24 kB  scans=0
DROP INDEX discovered_pages_signals_idx;
CREATE INDEX discovered_pages_signals_idx ON public.discovered_pages USING gin (signals);

-- 24 kB  scans=0
DROP INDEX idx_journalists_topics;
CREATE INDEX idx_journalists_topics ON public.news_journalists USING gin (topics);

-- 24 kB  scans=0
DROP INDEX video_channels_languages_idx;
CREATE INDEX video_channels_languages_idx ON public.video_channels USING gin (languages);

-- 16 kB  scans=0
DROP INDEX photo_sources_robots_idx;
CREATE INDEX photo_sources_robots_idx ON public.photo_sources USING btree (robots_status);

-- 16 kB  scans=0
DROP INDEX event_submissions_starts_at_idx;
CREATE INDEX event_submissions_starts_at_idx ON public.event_submissions USING btree (starts_at);

-- 16 kB  scans=0
DROP INDEX saved_searches_user_token_idx;
CREATE INDEX saved_searches_user_token_idx ON public.saved_searches USING btree (user_token, kind, last_used_at DESC);

-- 16 kB  scans=0
DROP INDEX search_query_stats_top_idx;
CREATE INDEX search_query_stats_top_idx ON public.search_query_stats USING btree (use_count DESC, last_used_at DESC);

-- 16 kB  scans=0
DROP INDEX idx_help_suggestions_status;
CREATE INDEX idx_help_suggestions_status ON public.help_suggestions USING btree (status, created_at DESC);

-- 16 kB  scans=0
DROP INDEX idx_help_suggestions_created;
CREATE INDEX idx_help_suggestions_created ON public.help_suggestions USING btree (created_at DESC);

-- 16 kB  scans=0
DROP INDEX idx_problems_type;
CREATE INDEX idx_problems_type ON public.news_problems USING btree (event_type);

-- 16 kB  scans=0
DROP INDEX idx_problems_country;
CREATE INDEX idx_problems_country ON public.news_problems USING btree (country_code);

-- 16 kB  scans=0
DROP INDEX idx_problems_key;
CREATE INDEX idx_problems_key ON public.news_problems USING btree (problem_key);

-- 16 kB  scans=0
DROP INDEX upcoming_events_source_domain_idx;
CREATE INDEX upcoming_events_source_domain_idx ON public.upcoming_events USING btree (source_domain, starts_at) WHERE (source_domain IS NOT NULL);

-- 16 kB  scans=0
DROP INDEX upcoming_events_event_type_idx;
CREATE INDEX upcoming_events_event_type_idx ON public.upcoming_events USING btree (event_type, starts_at) WHERE (event_type IS NOT NULL);

-- 16 kB  scans=0
DROP INDEX upcoming_events_last_seen_idx;
CREATE INDEX upcoming_events_last_seen_idx ON public.upcoming_events USING btree (last_seen_at) WHERE (last_seen_at IS NOT NULL);

-- 16 kB  scans=0
DROP INDEX idx_undercovered_country;
CREATE INDEX idx_undercovered_country ON public.news_undercovered USING btree (event_country);

-- 16 kB  scans=0
DROP INDEX idx_problem_actions_problem;
CREATE INDEX idx_problem_actions_problem ON public.news_problem_actions USING btree (problem_id);

-- 16 kB  scans=0
DROP INDEX idx_problem_actions_status;
CREATE INDEX idx_problem_actions_status ON public.news_problem_actions USING btree (status);

-- 16 kB  scans=0
DROP INDEX idx_problem_actions_key;
CREATE INDEX idx_problem_actions_key ON public.news_problem_actions USING btree (action_key);

-- 16 kB  scans=0
DROP INDEX idx_deserts_country;
CREATE INDEX idx_deserts_country ON public.news_deserts USING btree (country_code);

-- 16 kB  scans=0
DROP INDEX idx_deserts_pop;
CREATE INDEX idx_deserts_pop ON public.news_deserts USING btree (population DESC);

-- 16 kB  scans=0
DROP INDEX event_sources_active_priority_idx;
CREATE INDEX event_sources_active_priority_idx ON public.event_sources USING btree (source_priority, id) WHERE (is_active = true);

-- 16 kB  scans=0
DROP INDEX event_sources_tier_idx;
CREATE INDEX event_sources_tier_idx ON public.event_sources USING btree (politeness_tier) WHERE (is_active = true);

-- 16 kB  scans=0
DROP INDEX event_sources_crawl_status_idx;
CREATE INDEX event_sources_crawl_status_idx ON public.event_sources USING btree (crawl_status, last_fetched_at DESC) WHERE (crawl_status <> 'ok'::text);

-- 16 kB  scans=0
DROP INDEX legal_policies_status_idx;
CREATE INDEX legal_policies_status_idx ON public.legal_policies USING btree (status, confidence DESC) WHERE (status = ANY (ARRAY['prohibited'::text, 'restricted'::text]));

-- 16 kB  scans=0
DROP INDEX legal_policies_scanned_idx;
CREATE INDEX legal_policies_scanned_idx ON public.legal_policies USING btree (scanned_at DESC);

-- 16 kB  scans=0
DROP INDEX site_crawl_host_idx;
CREATE INDEX site_crawl_host_idx ON public.site_crawl_results USING btree (host, started_at DESC);

-- 16 kB  scans=0
DROP INDEX discovered_pages_crawl_idx;
CREATE INDEX discovered_pages_crawl_idx ON public.discovered_pages USING btree (crawl_id, depth, priority DESC);

-- 16 kB  scans=0
DROP INDEX discovered_pages_url_idx;
CREATE INDEX discovered_pages_url_idx ON public.discovered_pages USING btree (url);

-- 16 kB  scans=0
DROP INDEX crawl_events_crawl_idx;
CREATE INDEX crawl_events_crawl_idx ON public.crawl_events USING btree (crawl_id, starts_at);

-- 16 kB  scans=0
DROP INDEX crawl_events_hash_idx;
CREATE INDEX crawl_events_hash_idx ON public.crawl_events USING btree (content_hash) WHERE (content_hash IS NOT NULL);

-- 16 kB  scans=0
DROP INDEX crawl_events_extraction_idx;
CREATE INDEX crawl_events_extraction_idx ON public.crawl_events USING btree (extraction, confidence DESC);

-- 16 kB  scans=0
DROP INDEX site_intelligence_drift_idx;
CREATE INDEX site_intelligence_drift_idx ON public.site_intelligence USING gin (drift_signals);

-- 16 kB  scans=0
DROP INDEX crawl_events_embedding_idx;
CREATE INDEX crawl_events_embedding_idx ON public.crawl_events USING hnsw (embedding vector_cosine_ops) WHERE (embedding IS NOT NULL);

-- 16 kB  scans=0
DROP INDEX upcoming_events_embedding_idx;
CREATE INDEX upcoming_events_embedding_idx ON public.upcoming_events USING hnsw (embedding vector_cosine_ops) WHERE (embedding IS NOT NULL);

-- 16 kB  scans=0
DROP INDEX feedback_bug_reports_type_idx;
CREATE INDEX feedback_bug_reports_type_idx ON public.feedback_bug_reports USING btree (bug_type, created_at DESC);

-- 16 kB  scans=0
DROP INDEX nn_event_embeddings_hnsw_idx;
CREATE INDEX nn_event_embeddings_hnsw_idx ON public.nn_event_embeddings USING hnsw (vector vector_cosine_ops);

-- 16 kB  scans=0
DROP INDEX nn_training_runs_status_idx;
CREATE INDEX nn_training_runs_status_idx ON public.nn_training_runs USING btree (status, started_at DESC) WHERE (status = 'running'::text);

-- 16 kB  scans=0
DROP INDEX idx_source_evaluations_score;
CREATE INDEX idx_source_evaluations_score ON public.source_evaluations USING btree (final_score DESC NULLS LAST);

-- 16 kB  scans=0
DROP INDEX idx_source_evaluations_expires;
CREATE INDEX idx_source_evaluations_expires ON public.source_evaluations USING btree (expires_at) WHERE (expires_at IS NOT NULL);

-- 16 kB  scans=0
DROP INDEX idx_analytics_reactions_pin;
CREATE INDEX idx_analytics_reactions_pin ON public.analytics_reactions USING btree (pin_id, reaction);

-- 16 kB  scans=0
DROP INDEX nn_training_runs_model_idx;
CREATE INDEX nn_training_runs_model_idx ON public.nn_training_runs USING btree (model_name, started_at DESC);

-- 16 kB  scans=0
DROP INDEX idx_search_log_unsatisfied;
CREATE INDEX idx_search_log_unsatisfied ON public.news_search_log USING btree (created_at DESC) WHERE ((unsatisfied = true) AND (discovery_triggered = false));

-- 16 kB  scans=0
DROP INDEX idx_sci_focus;
CREATE INDEX idx_sci_focus ON public.news_science_sources USING btree (focus);

-- 16 kB  scans=0
DROP INDEX idx_sci_tier;
CREATE INDEX idx_sci_tier ON public.news_science_sources USING btree (science_tier);

-- 16 kB  scans=0
DROP INDEX idx_sci_domain;
CREATE INDEX idx_sci_domain ON public.news_science_sources USING btree (domain);

-- 16 kB  scans=0
DROP INDEX nn_training_runs_cycle_idx;
CREATE INDEX nn_training_runs_cycle_idx ON public.nn_training_runs USING btree (cycle_id);

-- 16 kB  scans=0
DROP INDEX idx_mut_stage;
CREATE INDEX idx_mut_stage ON public.news_event_mutation USING btree (stage);

-- 16 kB  scans=0
DROP INDEX nn_model_registry_model_idx;
CREATE INDEX nn_model_registry_model_idx ON public.nn_model_registry USING btree (model_name, trained_at DESC);

-- 16 kB  scans=0
DROP INDEX nn_dataset_versions_snapshot_idx;
CREATE INDEX nn_dataset_versions_snapshot_idx ON public.nn_dataset_versions USING btree (snapshot_at DESC);

-- 16 kB  scans=0
DROP INDEX idx_failures_session;
CREATE INDEX idx_failures_session ON public.search_failures USING btree (session_id);

-- 16 kB  scans=0
DROP INDEX idx_failures_type;
CREATE INDEX idx_failures_type ON public.search_failures USING btree (failure_type);

-- 16 kB  scans=0
DROP INDEX upcoming_events_priority_starts_idx;
CREATE INDEX upcoming_events_priority_starts_idx ON public.upcoming_events USING btree (source_priority, starts_at) WHERE (source_priority IS NOT NULL);

-- 16 kB  scans=0
DROP INDEX idx_gaps_domain;
CREATE INDEX idx_gaps_domain ON public.xyzo_search_gaps USING btree (domain);

-- 16 kB  scans=0
DROP INDEX idx_gaps_intent;
CREATE INDEX idx_gaps_intent ON public.xyzo_search_gaps USING btree (intent);

-- 16 kB  scans=0
DROP INDEX upcoming_events_starts_at_idx;
CREATE INDEX upcoming_events_starts_at_idx ON public.upcoming_events USING btree (starts_at);

-- 16 kB  scans=0
DROP INDEX idx_gaps_importance;
CREATE INDEX idx_gaps_importance ON public.xyzo_search_gaps USING btree (importance_score DESC);

-- 16 kB  scans=0
DROP INDEX idx_gaps_growth;
CREATE INDEX idx_gaps_growth ON public.xyzo_search_gaps USING btree (growth_rate DESC);

-- 16 kB  scans=0
DROP INDEX idx_ola_org;
CREATE INDEX idx_ola_org ON public.news_org_location_anchors USING btree (org_name_normalized);

-- 16 kB  scans=0
DROP INDEX idx_ola_country;
CREATE INDEX idx_ola_country ON public.news_org_location_anchors USING btree (country);

-- 16 kB  scans=0
DROP INDEX idx_journalists_country;
CREATE INDEX idx_journalists_country ON public.news_journalists USING btree (country);

-- 16 kB  scans=0
DROP INDEX idx_journalists_city;
CREATE INDEX idx_journalists_city ON public.news_journalists USING btree (city);

-- 16 kB  scans=0
DROP INDEX idx_journalists_type;
CREATE INDEX idx_journalists_type ON public.news_journalists USING btree (journalist_type);

-- 16 kB  scans=0
DROP INDEX idx_journalists_status;
CREATE INDEX idx_journalists_status ON public.news_journalists USING btree (profile_status);

-- 16 kB  scans=0
DROP INDEX idx_journalists_org;
CREATE INDEX idx_journalists_org ON public.news_journalists USING btree (organization_id);

-- 16 kB  scans=0
DROP INDEX client_perf_day_browser;
CREATE INDEX client_perf_day_browser ON public.client_perf USING btree (day, browser);

-- 16 kB  scans=0
DROP INDEX idx_aj_rel;
CREATE INDEX idx_aj_rel ON public.news_article_journalists USING btree (relationship);

-- 16 kB  scans=0
DROP INDEX idx_author_urls_journalist;
CREATE INDEX idx_author_urls_journalist ON public.news_author_urls USING btree (journalist_id);

-- 16 kB  scans=0
DROP INDEX idx_author_urls_source;
CREATE INDEX idx_author_urls_source ON public.news_author_urls USING btree (source_id);

-- 16 kB  scans=0
DROP INDEX news_area_requests_community_idx;
CREATE INDEX news_area_requests_community_idx ON public.news_area_requests USING btree (public_visible, community_status, requested_at DESC) WHERE (request_source = 'recommend-news'::text);

-- 16 kB  scans=0
DROP INDEX idx_aa_url;
CREATE INDEX idx_aa_url ON public.news_article_authors USING btree (author_url);

-- 16 kB  scans=0
DROP INDEX news_area_request_replies_request_idx;
CREATE INDEX news_area_request_replies_request_idx ON public.news_area_request_replies USING btree (request_id);

-- 16 kB  scans=0
DROP INDEX news_area_request_votes_request_idx;
CREATE INDEX news_area_request_votes_request_idx ON public.news_area_request_votes USING btree (request_id);

-- 16 kB  scans=0
DROP INDEX news_quality_reports_type_created_idx;
CREATE INDEX news_quality_reports_type_created_idx ON public.news_quality_reports USING btree (report_type, created_at DESC);

-- 16 kB  scans=0
DROP INDEX photo_sources_country_idx;
CREATE INDEX photo_sources_country_idx ON public.photo_sources USING btree (country);

-- 16 kB  scans=0
DROP INDEX photo_sources_source_type_idx;
CREATE INDEX photo_sources_source_type_idx ON public.photo_sources USING btree (source_type);

-- 16 kB  scans=0
DROP INDEX news_quality_reports_created_idx;
CREATE INDEX news_quality_reports_created_idx ON public.news_quality_reports USING btree (created_at DESC);

-- 16 kB  scans=0
DROP INDEX pins_source_type_idx;
CREATE INDEX pins_source_type_idx ON public.pins USING btree (source_type);

-- 16 kB  scans=0
DROP INDEX story_links_a2_idx;
CREATE INDEX story_links_a2_idx ON public.story_links USING btree (article_id_2);

-- 16 kB  scans=0
DROP INDEX video_article_matches_similarity_idx;
CREATE INDEX video_article_matches_similarity_idx ON public.video_article_matches USING btree (similarity DESC);

-- 16 kB  scans=0
DROP INDEX story_links_a1_idx;
CREATE INDEX story_links_a1_idx ON public.story_links USING btree (article_id_1);

-- 16 kB  scans=0
DROP INDEX idx_discovery_metrics_created;
CREATE INDEX idx_discovery_metrics_created ON public.news_discovery_step_metrics USING btree (created_at DESC);

-- 16 kB  scans=0
DROP INDEX idx_discovery_metrics_step;
CREATE INDEX idx_discovery_metrics_step ON public.news_discovery_step_metrics USING btree (step_name);

-- 16 kB  scans=0
DROP INDEX idx_reports_validation;
CREATE INDEX idx_reports_validation ON public.news_quality_reports USING btree (validation_status);

-- 16 kB  scans=0
DROP INDEX idx_gazetteer_city;
CREATE INDEX idx_gazetteer_city ON public.gazetteer USING btree (city);

-- 16 kB  scans=0
DROP INDEX news_area_requests_session_idx;
CREATE INDEX news_area_requests_session_idx ON public.news_area_requests USING btree (session_id, requested_at DESC);

-- 16 kB  scans=0
DROP INDEX news_area_requests_geo_idx;
CREATE INDEX news_area_requests_geo_idx ON public.news_area_requests USING btree (center_lat, center_lng);

-- 16 kB  scans=0
DROP INDEX news_area_requests_status_idx;
CREATE INDEX news_area_requests_status_idx ON public.news_area_requests USING btree (status, requested_at) WHERE (status = ANY (ARRAY['pending'::text, 'processing'::text]));

-- 16 kB  scans=0
DROP INDEX news_quality_reports_time_idx;
CREATE INDEX news_quality_reports_time_idx ON public.news_quality_reports USING btree (created_at DESC);

-- 16 kB  scans=0
DROP INDEX news_quality_reports_type_idx;
CREATE INDEX news_quality_reports_type_idx ON public.news_quality_reports USING btree (report_type, created_at DESC);

-- 16 kB  scans=0
DROP INDEX idx_xyzo_rel_subject;
CREATE INDEX idx_xyzo_rel_subject ON public.xyzo_entity_relationships USING btree (subject_qid);

-- 16 kB  scans=0
DROP INDEX idx_xyzo_rel_predicate;
CREATE INDEX idx_xyzo_rel_predicate ON public.xyzo_entity_relationships USING btree (predicate);

-- 16 kB  scans=0
DROP INDEX news_user_locations_country_idx;
CREATE INDEX news_user_locations_country_idx ON public.news_user_locations USING btree (home_country);

-- 16 kB  scans=0
DROP INDEX news_re_evaluate_requests_public_idx;
CREATE INDEX news_re_evaluate_requests_public_idx ON public.news_re_evaluate_requests USING btree (public_visible, community_status, requested_at DESC);

-- 16 kB  scans=0
DROP INDEX news_request_votes_vote_idx;
CREATE INDEX news_request_votes_vote_idx ON public.news_request_votes USING btree (vote);

-- 16 kB  scans=0
DROP INDEX news_request_votes_request_idx;
CREATE INDEX news_request_votes_request_idx ON public.news_request_votes USING btree (request_id);

-- 16 kB  scans=0
DROP INDEX news_link_feedback_status_idx;
CREATE INDEX news_link_feedback_status_idx ON public.news_link_feedback USING btree (status, created_at);

-- 16 kB  scans=0
DROP INDEX news_link_feedback_events_idx;
CREATE INDEX news_link_feedback_events_idx ON public.news_link_feedback USING btree (event_a, event_b);

-- 16 kB  scans=0
DROP INDEX news_re_evaluate_requests_pin_idx;
CREATE INDEX news_re_evaluate_requests_pin_idx ON public.news_re_evaluate_requests USING btree (pin_id);

-- 16 kB  scans=0
DROP INDEX news_re_evaluate_requests_status_idx;
CREATE INDEX news_re_evaluate_requests_status_idx ON public.news_re_evaluate_requests USING btree (status, requested_at) WHERE (status = ANY (ARRAY['queued'::text, 'running'::text]));

-- 16 kB  scans=0
DROP INDEX idx_city_value_curated_region;
CREATE INDEX idx_city_value_curated_region ON public.city_value_curated USING btree (region);

-- 16 kB  scans=0
DROP INDEX idx_city_value_curated_priority;
CREATE INDEX idx_city_value_curated_priority ON public.city_value_curated USING btree (priority DESC);

-- 16 kB  scans=0
DROP INDEX user_news_submissions_status_idx;
CREATE INDEX user_news_submissions_status_idx ON public.user_news_submissions USING btree (status, created_at DESC);

-- 16 kB  scans=0
DROP INDEX idx_ai_flag_reports_report_type;
CREATE INDEX idx_ai_flag_reports_report_type ON public.ai_flag_reports USING btree (report_type);

-- 16 kB  scans=0
DROP INDEX idx_ai_flag_reports_ai_action;
CREATE INDEX idx_ai_flag_reports_ai_action ON public.ai_flag_reports USING btree (ai_action);

-- 16 kB  scans=0
DROP INDEX pins_category_idx;
CREATE INDEX pins_category_idx ON public.pins USING btree (category);

-- 16 kB  scans=0
DROP INDEX news_quality_reports_session_idx;
CREATE INDEX news_quality_reports_session_idx ON public.news_quality_reports USING btree (session_id) WHERE (session_id IS NOT NULL);

-- 16 kB  scans=0
DROP INDEX idx_syn_is_original;
CREATE INDEX idx_syn_is_original ON public.news_article_syndication USING btree (is_original) WHERE (is_original = true);

-- 16 kB  scans=0
DROP INDEX idx_syn_is_syndicated;
CREATE INDEX idx_syn_is_syndicated ON public.news_article_syndication USING btree (is_syndicated_copy) WHERE (is_syndicated_copy = true);

-- 16 kB  scans=0
DROP INDEX idx_syn_chain_depth;
CREATE INDEX idx_syn_chain_depth ON public.news_article_syndication USING btree (syndication_chain_depth);

-- 16 kB  scans=0
DROP INDEX upcoming_events_category_idx;
CREATE INDEX upcoming_events_category_idx ON public.upcoming_events USING btree (category) WHERE (category IS NOT NULL);

-- 16 kB  scans=0
DROP INDEX event_submissions_status_idx;
CREATE INDEX event_submissions_status_idx ON public.event_submissions USING btree (status, submitted_at DESC);

-- 8192 bytes  scans=0
DROP INDEX nn_inference_queue_stale_idx;
CREATE INDEX nn_inference_queue_stale_idx ON public.nn_inference_queue USING btree (enqueued_at) WHERE (status = 'pending'::text);

-- 8192 bytes  scans=0
DROP INDEX nn_inference_queue_article_idx;
CREATE INDEX nn_inference_queue_article_idx ON public.nn_inference_queue USING btree (article_id) WHERE (status = 'pending'::text);

-- 8192 bytes  scans=0
DROP INDEX nn_event_similarity_graph_a_rank_idx;
CREATE INDEX nn_event_similarity_graph_a_rank_idx ON public.nn_event_similarity_graph USING btree (event_a, rank) WHERE (score > (0.4)::double precision);

-- 8192 bytes  scans=0
DROP INDEX nn_event_similarity_graph_score_idx;
CREATE INDEX nn_event_similarity_graph_score_idx ON public.nn_event_similarity_graph USING btree (event_b, score DESC) WHERE (score > (0.5)::double precision);

-- 8192 bytes  scans=0
DROP INDEX nn_story_language_tracking_language_idx;
CREATE INDEX nn_story_language_tracking_language_idx ON public.nn_story_language_tracking USING btree (language_code, nn_coverage_score DESC) WHERE (nn_coverage_score IS NOT NULL);

-- 8192 bytes  scans=0
DROP INDEX nn_coverage_grid_country_idx;
CREATE INDEX nn_coverage_grid_country_idx ON public.nn_coverage_grid USING btree (country, heat_score DESC) WHERE (country IS NOT NULL);

-- 8192 bytes  scans=0
DROP INDEX nn_embedding_invalidations_pending_idx;
CREATE INDEX nn_embedding_invalidations_pending_idx ON public.nn_embedding_invalidations USING btree (invalidated_at) WHERE (reencoded_at IS NULL);

-- 8192 bytes  scans=0
DROP INDEX nn_inference_queue_status_idx;
CREATE INDEX nn_inference_queue_status_idx ON public.nn_inference_queue USING btree (status, priority DESC, enqueued_at) WHERE (status = 'pending'::text);

-- 8192 bytes  scans=0
DROP INDEX nn_entity_cache_primary_idx;
CREATE INDEX nn_entity_cache_primary_idx ON public.nn_entity_cache USING btree (entity_type, entity_id);

-- 8192 bytes  scans=0
DROP INDEX nn_article_velocity_velocity_idx;
CREATE INDEX nn_article_velocity_velocity_idx ON public.nn_article_velocity USING btree (velocity_clicks DESC, snapshot_at DESC);

-- 8192 bytes  scans=0
DROP INDEX nn_coverage_grid_velocity_idx;
CREATE INDEX nn_coverage_grid_velocity_idx ON public.nn_coverage_grid USING btree (event_velocity DESC, updated_at);

-- 8192 bytes  scans=0
DROP INDEX nn_coverage_grid_heat_idx;
CREATE INDEX nn_coverage_grid_heat_idx ON public.nn_coverage_grid USING btree (heat_score DESC, updated_at);

-- 8192 bytes  scans=0
DROP INDEX idx_ai_flag_reports_article_id;
CREATE INDEX idx_ai_flag_reports_article_id ON public.ai_flag_reports USING btree (article_id) WHERE (article_id IS NOT NULL);

-- 8192 bytes  scans=0
DROP INDEX nn_city_embeddings_city_idx;
CREATE INDEX nn_city_embeddings_city_idx ON public.nn_city_embeddings USING btree (city_id);

-- 8192 bytes  scans=0
DROP INDEX nn_country_embeddings_country_idx;
CREATE INDEX nn_country_embeddings_country_idx ON public.nn_country_embeddings USING btree (country_code);

-- 8192 bytes  scans=0
DROP INDEX news_request_replies_request_idx;
CREATE INDEX news_request_replies_request_idx ON public.news_request_replies USING btree (request_id);

-- 8192 bytes  scans=0
DROP INDEX pins_created_only_idx;
CREATE INDEX pins_created_only_idx ON public.pins USING btree (created_at DESC, id DESC) WHERE (published_at IS NULL);

-- 8192 bytes  scans=0
DROP INDEX nn_event_velocity_snapshot_idx;
CREATE INDEX nn_event_velocity_snapshot_idx ON public.nn_event_velocity USING btree (snapshot_at DESC);

-- 8192 bytes  scans=0
DROP INDEX nn_ranking_session_snapshot_home_idx;
CREATE INDEX nn_ranking_session_snapshot_home_idx ON public.nn_ranking_session_snapshot USING btree (home_country, snapshot_at DESC) WHERE (home_country IS NOT NULL);

-- 8192 bytes  scans=0
DROP INDEX nn_score_history_entity_idx;
CREATE INDEX nn_score_history_entity_idx ON public.nn_score_history USING btree (model_name, entity_type, entity_id, predicted_at DESC);

-- 8192 bytes  scans=0
DROP INDEX idx_jle_journalist;
CREATE INDEX idx_jle_journalist ON public.news_journalist_location_evidence USING btree (journalist_id);

-- 8192 bytes  scans=0
DROP INDEX idx_sf_parent;
CREATE INDEX idx_sf_parent ON public.news_source_families USING btree (parent_source_id);

-- 8192 bytes  scans=0
DROP INDEX idx_sf_child;
CREATE INDEX idx_sf_child ON public.news_source_families USING btree (child_source_id);

-- 8192 bytes  scans=0
DROP INDEX idx_af_source;
CREATE INDEX idx_af_source ON public.news_article_fingerprints USING btree (source_id);

-- 8192 bytes  scans=0
DROP INDEX nn_zoom_city_session_idx;
CREATE INDEX nn_zoom_city_session_idx ON public.nn_zoom_city_interest USING btree (session_id, snapshot_at DESC);

-- 8192 bytes  scans=0
DROP INDEX nn_zoom_city_score_idx;
CREATE INDEX nn_zoom_city_score_idx ON public.nn_zoom_city_interest USING btree (zoom_weighted_score DESC);

-- 8192 bytes  scans=0
DROP INDEX nn_zoom_city_city_idx;
CREATE INDEX nn_zoom_city_city_idx ON public.nn_zoom_city_interest USING btree (city_name, country_code, snapshot_at DESC);

-- 8192 bytes  scans=0
DROP INDEX idx_af_published;
CREATE INDEX idx_af_published ON public.news_article_fingerprints USING btree (published_at);

-- 8192 bytes  scans=0
DROP INDEX upcoming_events_city_idx;
CREATE INDEX upcoming_events_city_idx ON public.upcoming_events USING btree (lower(city)) WHERE (city IS NOT NULL);

-- 8192 bytes  scans=0
DROP INDEX upcoming_events_country_idx;
CREATE INDEX upcoming_events_country_idx ON public.upcoming_events USING btree (country_code) WHERE (country_code IS NOT NULL);

-- 8192 bytes  scans=0
DROP INDEX feed_submissions_created_idx;
CREATE INDEX feed_submissions_created_idx ON public.feed_submissions USING btree (created_at DESC);

-- 8192 bytes  scans=0
DROP INDEX upcoming_events_geo_idx;
CREATE INDEX upcoming_events_geo_idx ON public.upcoming_events USING btree (lat, lng) WHERE ((lat IS NOT NULL) AND (lng IS NOT NULL));

-- 8192 bytes  scans=0
DROP INDEX nn_coverage_recommendations_country_idx;
CREATE INDEX nn_coverage_recommendations_country_idx ON public.nn_coverage_recommendations USING btree (country_code, language, rank);

-- 8192 bytes  scans=0
DROP INDEX feed_submissions_status_idx;
CREATE INDEX feed_submissions_status_idx ON public.feed_submissions USING btree (status);

-- 8192 bytes  scans=0
DROP INDEX news_articles_quality_idx;
CREATE INDEX news_articles_quality_idx ON public.news_articles USING btree (quality_score) WHERE (quality_score < (0.5)::double precision);

-- 8192 bytes  scans=0
DROP INDEX nn_score_history_drift_idx;
CREATE INDEX nn_score_history_drift_idx ON public.nn_score_history USING btree (entity_id, predicted_at DESC) WHERE (score_delta IS NOT NULL);

-- 8192 bytes  scans=0
DROP INDEX audio_people_role_idx;
CREATE INDEX audio_people_role_idx ON public.audio_people USING btree (role);

-- 8192 bytes  scans=0
DROP INDEX audio_people_name_idx;
CREATE INDEX audio_people_name_idx ON public.audio_people USING btree (normalized_name);

-- 8192 bytes  scans=0
DROP INDEX audio_episode_people_person_idx;
CREATE INDEX audio_episode_people_person_idx ON public.audio_episode_people USING btree (person_id);

-- 8192 bytes  scans=0
DROP INDEX nn_feedback_used_idx;
CREATE INDEX nn_feedback_used_idx ON public.nn_feedback USING btree (used_in_dataset_hash) WHERE (used_in_dataset_hash IS NOT NULL);

-- 8192 bytes  scans=0
DROP INDEX cgc_city_idx;
CREATE INDEX cgc_city_idx ON public.city_graph_connections USING btree (city_id);

-- 8192 bytes  scans=0
DROP INDEX nn_feedback_session_idx;
CREATE INDEX nn_feedback_session_idx ON public.nn_feedback USING btree (session_id, created_at DESC) WHERE (session_id IS NOT NULL);

-- 8192 bytes  scans=0
DROP INDEX cgc_connected_idx;
CREATE INDEX cgc_connected_idx ON public.city_graph_connections USING btree (connected_city_id);

-- 8192 bytes  scans=0
DROP INDEX idx_cl_type;
CREATE INDEX idx_cl_type ON public.news_event_claims USING btree (claim_type);

-- 8192 bytes  scans=0
DROP INDEX upcoming_events_state_idx;
CREATE INDEX upcoming_events_state_idx ON public.upcoming_events USING btree (state, starts_at) WHERE (state IS NOT NULL);

-- 8192 bytes  scans=0
DROP INDEX upcoming_events_content_hash_idx;
CREATE INDEX upcoming_events_content_hash_idx ON public.upcoming_events USING btree (content_hash) WHERE (content_hash IS NOT NULL);

-- 8192 bytes  scans=0
DROP INDEX idx_cl_status;
CREATE INDEX idx_cl_status ON public.news_event_claims USING btree (status);

-- 8192 bytes  scans=0
DROP INDEX idx_cons_status;
CREATE INDEX idx_cons_status ON public.news_event_consequences USING btree (observation_status);

-- 8192 bytes  scans=0
DROP INDEX idx_shutdown_complaints_created;
CREATE INDEX idx_shutdown_complaints_created ON public.shutdown_complaints USING btree (created_at);

-- 8192 bytes  scans=0
DROP INDEX cgc_type_idx;
CREATE INDEX cgc_type_idx ON public.city_graph_connections USING btree (connection_type);

-- 8192 bytes  scans=0
DROP INDEX idx_journey_search;
CREATE INDEX idx_journey_search ON public.search_journey_events USING btree (search_event_id) WHERE (search_event_id IS NOT NULL);

-- 8192 bytes  scans=0
DROP INDEX nn_user_corrections_session_idx;
CREATE INDEX nn_user_corrections_session_idx ON public.nn_user_corrections USING btree (session_id, created_at DESC) WHERE (session_id IS NOT NULL);

-- 8192 bytes  scans=0
DROP INDEX idx_problem_outcomes_problem;
CREATE INDEX idx_problem_outcomes_problem ON public.news_problem_outcomes USING btree (problem_id);

-- 8192 bytes  scans=0
DROP INDEX nn_ranking_session_snapshot_session_idx;
CREATE INDEX nn_ranking_session_snapshot_session_idx ON public.nn_ranking_session_snapshot USING btree (session_id, snapshot_at DESC);

-- 8192 bytes  scans=0
DROP INDEX idx_city_value_tag_type;
CREATE INDEX idx_city_value_tag_type ON public.city_value_tag USING btree (tag_type);

-- 8192 bytes  scans=0
DROP INDEX venues_city_name_idx;
CREATE INDEX venues_city_name_idx ON public.venues USING btree (lower(city_name));

-- 8192 bytes  scans=0
DROP INDEX venues_geo_idx;
CREATE INDEX venues_geo_idx ON public.venues USING gist (geog) WHERE (geog IS NOT NULL);

-- 8192 bytes  scans=0
DROP INDEX venues_country_idx;
CREATE INDEX venues_country_idx ON public.venues USING btree (country_code) WHERE (country_code IS NOT NULL);

-- 8192 bytes  scans=0
DROP INDEX organizers_domain_idx;
CREATE INDEX organizers_domain_idx ON public.organizers USING btree (domain) WHERE (domain IS NOT NULL);

-- 8192 bytes  scans=0
DROP INDEX organizers_kind_idx;
CREATE INDEX organizers_kind_idx ON public.organizers USING btree (kind) WHERE (kind IS NOT NULL);

-- 8192 bytes  scans=0
DROP INDEX people_company_idx;
CREATE INDEX people_company_idx ON public.people USING btree (company_id) WHERE (company_id IS NOT NULL);

-- 8192 bytes  scans=0
DROP INDEX companies_domain_idx;
CREATE INDEX companies_domain_idx ON public.companies USING btree (domain) WHERE (domain IS NOT NULL);

-- 8192 bytes  scans=0
DROP INDEX topics_parent_idx;
CREATE INDEX topics_parent_idx ON public.topics USING btree (parent_id) WHERE (parent_id IS NOT NULL);

-- 8192 bytes  scans=0
DROP INDEX idx_city_value_tag_name;
CREATE INDEX idx_city_value_tag_name ON public.city_value_tag USING btree (tag);

-- 8192 bytes  scans=0
DROP INDEX event_sources_country_idx;
CREATE INDEX event_sources_country_idx ON public.event_sources USING btree (country_code) WHERE (country_code IS NOT NULL);

-- 8192 bytes  scans=0
DROP INDEX video_people_role_idx;
CREATE INDEX video_people_role_idx ON public.video_people USING btree (role);

-- 8192 bytes  scans=0
DROP INDEX event_sources_backoff_idx;
CREATE INDEX event_sources_backoff_idx ON public.event_sources USING btree (backoff_until) WHERE (backoff_until IS NOT NULL);

-- 8192 bytes  scans=0
DROP INDEX event_venues_venue_idx;
CREATE INDEX event_venues_venue_idx ON public.event_venues USING btree (venue_id);

-- 8192 bytes  scans=0
DROP INDEX event_organizers_organizer_idx;
CREATE INDEX event_organizers_organizer_idx ON public.event_organizers USING btree (organizer_id);

-- 8192 bytes  scans=0
DROP INDEX event_topics_topic_idx;
CREATE INDEX event_topics_topic_idx ON public.event_topics USING btree (topic_id);

-- 8192 bytes  scans=0
DROP INDEX event_speakers_person_idx;
CREATE INDEX event_speakers_person_idx ON public.event_speakers USING btree (person_id);

-- 8192 bytes  scans=0
DROP INDEX event_artists_person_idx;
CREATE INDEX event_artists_person_idx ON public.event_artists USING btree (person_id);

-- 8192 bytes  scans=0
DROP INDEX event_performers_person_idx;
CREATE INDEX event_performers_person_idx ON public.event_performers USING btree (person_id);

-- 8192 bytes  scans=0
DROP INDEX event_relations_related_idx;
CREATE INDEX event_relations_related_idx ON public.event_relations USING btree (related_id);

-- 8192 bytes  scans=0
DROP INDEX event_discoveries_host_idx;
CREATE INDEX event_discoveries_host_idx ON public.event_discoveries USING btree (host, probed_at DESC);

-- 8192 bytes  scans=0
DROP INDEX event_discoveries_pattern_idx;
CREATE INDEX event_discoveries_pattern_idx ON public.event_discoveries USING btree (pattern_id, status) WHERE (pattern_id IS NOT NULL);

-- 8192 bytes  scans=0
DROP INDEX upcoming_events_venue_idx;
CREATE INDEX upcoming_events_venue_idx ON public.upcoming_events USING btree (venue_id) WHERE (venue_id IS NOT NULL);

-- 8192 bytes  scans=0
DROP INDEX upcoming_events_organizer_idx;
CREATE INDEX upcoming_events_organizer_idx ON public.upcoming_events USING btree (organizer_id) WHERE (organizer_id IS NOT NULL);

-- 8192 bytes  scans=0
DROP INDEX video_people_name_idx;
CREATE INDEX video_people_name_idx ON public.video_people USING btree (normalized_name);

-- 8192 bytes  scans=0
DROP INDEX pins_spread_position_gix;
CREATE INDEX pins_spread_position_gix ON public.pins USING gist (spread_position) WHERE (spread_position IS NOT NULL);

-- 8192 bytes  scans=0
DROP INDEX video_item_people_person_idx;
CREATE INDEX video_item_people_person_idx ON public.video_item_people USING btree (person_id);

-- 8192 bytes  scans=0
DROP INDEX idx_city_value_history_city;
CREATE INDEX idx_city_value_history_city ON public.city_value_history USING btree (city_id);

-- 8192 bytes  scans=0
DROP INDEX idx_grl_confidence;
CREATE INDEX idx_grl_confidence ON public.news_geo_resolution_log USING btree (final_confidence);

-- 8192 bytes  scans=0
DROP INDEX site_crawl_started_idx;
CREATE INDEX site_crawl_started_idx ON public.site_crawl_results USING btree (started_at DESC) WHERE (finished_at IS NULL);

-- 8192 bytes  scans=0
DROP INDEX idx_grl_resolved;
CREATE INDEX idx_grl_resolved ON public.news_geo_resolution_log USING btree (resolved_at);

-- 8192 bytes  scans=0
DROP INDEX news_trending_time_idx;
CREATE INDEX news_trending_time_idx ON public.news_trending USING btree (calculated_at DESC);

-- 8192 bytes  scans=0
DROP INDEX community_details_mod_status_idx;
CREATE INDEX community_details_mod_status_idx ON public.community_details USING btree (mod_status) WHERE (mod_status = ANY (ARRAY['rejected'::text, 'uncertain'::text]));

-- 8192 bytes  scans=0
DROP INDEX idx_nn_feedback_target;
CREATE INDEX idx_nn_feedback_target ON public.nn_feedback USING btree (feedback_target_type, feedback_target_id, valid_until);

-- 8192 bytes  scans=0
DROP INDEX audio_episode_topics_topic_idx;
CREATE INDEX audio_episode_topics_topic_idx ON public.audio_episode_topics USING btree (topic_id);

-- 8192 bytes  scans=0
DROP INDEX audio_episode_entities_entity_idx;
CREATE INDEX audio_episode_entities_entity_idx ON public.audio_episode_entities USING btree (entity_id);

-- 8192 bytes  scans=0
DROP INDEX site_intelligence_refreshed_idx;
CREATE INDEX site_intelligence_refreshed_idx ON public.site_intelligence USING btree (refreshed_at) WHERE (last_error IS NULL);

-- 8192 bytes  scans=0
DROP INDEX site_intelligence_format_idx;
CREATE INDEX site_intelligence_format_idx ON public.site_intelligence USING btree (format_version);

-- 8192 bytes  scans=0
DROP INDEX news_trending_region_idx;
CREATE INDEX news_trending_region_idx ON public.news_trending USING btree (region, trend_score DESC);

-- 8192 bytes  scans=0
DROP INDEX idx_city_value_history_time;
CREATE INDEX idx_city_value_history_time ON public.city_value_history USING btree (recorded_at DESC);

-- 8192 bytes  scans=0
DROP INDEX news_source_coverage_gaps_source_idx;
CREATE INDEX news_source_coverage_gaps_source_idx ON public.news_source_coverage_gaps USING btree (source_id);

-- 8192 bytes  scans=0
DROP INDEX classifier_runs_status_idx;
CREATE INDEX classifier_runs_status_idx ON public.classifier_runs USING btree (status, trained_at DESC) WHERE (status = 'ok'::text);

-- 8192 bytes  scans=0
DROP INDEX classifier_runs_trained_idx;
CREATE INDEX classifier_runs_trained_idx ON public.classifier_runs USING btree (trained_at DESC);

-- 8192 bytes  scans=0
DROP INDEX nn_city_embeddings_country_idx;
CREATE INDEX nn_city_embeddings_country_idx ON public.nn_city_embeddings USING btree (country_code);

-- 8192 bytes  scans=0
DROP INDEX news_source_coverage_gaps_gap_idx;
CREATE INDEX news_source_coverage_gaps_gap_idx ON public.news_source_coverage_gaps USING btree (gap_score DESC);

