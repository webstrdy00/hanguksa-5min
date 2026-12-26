-- 행이 없으면 관리자 API 가 404 를 돌려줘 긴급 중단을 할 수 없다. 이미 있는 행은 건드리지 않는다.
INSERT INTO "feature_flags" ("key", "enabled", "description")
VALUES
  ('daily_study', true, '오늘의 5문제 학습 진입'),
  ('question_report', true, '문항 오류 제보')
ON CONFLICT ("key") DO NOTHING;
