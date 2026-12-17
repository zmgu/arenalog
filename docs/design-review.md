# 화면 설계와 검수

이 프로젝트의 화면과 사용자 과업은 [검수 설정](../design.review.json)에 등록한다. [공통 기준](../../../design-system/PROJECTS.md)에서 플랫폼별 확인 항목을 찾는다.

1. 변경할 화면의 과업과 완료 조건을 정하고 이전 검수 근거를 비운다. 프로젝트 루트에서 아래 첫 명령으로 계획을 확인한다.
2. 대상 화면을 로컬에서 열고 변경 전과 후에 audit을 실행한다. 경고와 사용 흐름을 직접 확인한다.
3. 실제 기기와 결과를 화면별 evidence에 기록하고 gate로 누락을 확인한다. 확인하지 못한 항목은 빈칸으로 둔다.

~~~powershell
node "../../design-system/src/project.cjs" plan .
node "../../design-system/src/project.cjs" audit .
node "../../design-system/src/project.cjs" gate .
~~~

설계 이유와 예외는 이 프로젝트의 docs에 남긴다. 사용자 정보나 인증 자료는 기록하지 않는다.

이 작업 공간의 작업 일지는 프로젝트 루트 기준 `../../log/projects/arenalog/desktop/progress/YYYY/`에 둔다. gate 실행 요약은 같은 폴더의 design-review.md에 기록된다.
