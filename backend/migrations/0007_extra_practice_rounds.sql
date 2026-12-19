-- 추가 연습 (AGENTS.md §9 #19, 2026-12-13).
-- practice_round 0 = 오늘 학습, 1~2 = 그날의 추가 연습. 기존 행은 모두 0 이 된다.
-- 오늘 학습의 "하루 한 세션" 보장은 (user_id, study_date, 0) 유일성으로 그대로 유지된다.
ALTER TABLE "study_sessions" ADD COLUMN "practice_round" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "study_sessions" ADD CONSTRAINT "study_sessions_practice_round_check" CHECK ("study_sessions"."practice_round" between 0 and 2);--> statement-breakpoint
CREATE UNIQUE INDEX "study_sessions_user_date_round_key" ON "study_sessions" USING btree ("user_id","study_date","practice_round");--> statement-breakpoint
DROP INDEX "study_sessions_user_date_key";--> statement-breakpoint
-- 재배포 없이 끌 수 있도록 kill switch 를 등록한다. 운영자가 이미 만든 행은 건드리지 않는다.
INSERT INTO "feature_flags" ("key", "enabled", "description")
VALUES ('extra_practice', true, '오늘 학습 완료 후 추가 연습')
ON CONFLICT ("key") DO NOTHING;
