## 공통 디자인 검수

[화면 설계와 검수](docs/design-review.md)에 따라 설계 근거는 프로젝트에, 작업 일지는 log에 남긴다.

화면 작업 전 [공통 가이드](../../design-system/PROJECTS.md)를 읽고 design.review.json에 변경 화면과 사용자 과업을 등록한다.
기존 화면을 바꾸면 해당 evidence를 비운 뒤 `node "../../design-system/src/project.cjs" plan .`을 실행한다.
브라우저 화면은 로컬에서 실행 후 `node "../../design-system/src/project.cjs" audit .`으로 변경 전후를 비교한다.
실제 검수 근거를 항목별로 기록하고 완료 전 `node "../../design-system/src/project.cjs" gate .`을 실행한다.
도구나 실기기가 없으면 미검수 항목을 명시한다. 결과를 임의로 채우지 않는다.
