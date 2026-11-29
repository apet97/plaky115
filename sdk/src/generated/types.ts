// AUTO-GENERATED FILE. Do not edit by hand.
export interface paths {
    readonly "/v1/public/spaces": {
        readonly parameters: {
            readonly query?: never;
            readonly header?: never;
            readonly path?: never;
            readonly cookie?: never;
        };
        readonly get: operations["listSpaces"];
        readonly put?: never;
        readonly post?: never;
        readonly delete?: never;
        readonly options?: never;
        readonly head?: never;
        readonly patch?: never;
        readonly trace?: never;
    };
    readonly "/v1/public/spaces/{spaceId}": {
        readonly parameters: {
            readonly query?: never;
            readonly header?: never;
            readonly path?: never;
            readonly cookie?: never;
        };
        readonly get: operations["getSpace"];
        readonly put?: never;
        readonly post?: never;
        readonly delete?: never;
        readonly options?: never;
        readonly head?: never;
        readonly patch?: never;
        readonly trace?: never;
    };
    readonly "/v1/public/spaces/{spaceId}/boards": {
        readonly parameters: {
            readonly query?: never;
            readonly header?: never;
            readonly path?: never;
            readonly cookie?: never;
        };
        readonly get: operations["listBoards"];
        readonly put?: never;
        readonly post?: never;
        readonly delete?: never;
        readonly options?: never;
        readonly head?: never;
        readonly patch?: never;
        readonly trace?: never;
    };
    readonly "/v1/public/spaces/{spaceId}/boards/{boardId}": {
        readonly parameters: {
            readonly query?: never;
            readonly header?: never;
            readonly path?: never;
            readonly cookie?: never;
        };
        readonly get: operations["getBoard"];
        readonly put?: never;
        readonly post?: never;
        readonly delete?: never;
        readonly options?: never;
        readonly head?: never;
        readonly patch?: never;
        readonly trace?: never;
    };
    readonly "/v1/public/spaces/{spaceId}/boards/{boardId}/item-groups": {
        readonly parameters: {
            readonly query?: never;
            readonly header?: never;
            readonly path?: never;
            readonly cookie?: never;
        };
        readonly get: operations["listItemGroups"];
        readonly put?: never;
        readonly post: operations["createItemGroup"];
        readonly delete?: never;
        readonly options?: never;
        readonly head?: never;
        readonly patch?: never;
        readonly trace?: never;
    };
    readonly "/v1/public/spaces/{spaceId}/boards/{boardId}/item-groups/{itemGroupId}": {
        readonly parameters: {
            readonly query?: never;
            readonly header?: never;
            readonly path?: never;
            readonly cookie?: never;
        };
        readonly get: operations["getItemGroup"];
        readonly put: operations["updateItemGroup"];
        readonly post?: never;
        readonly delete: operations["deleteItemGroup"];
        readonly options?: never;
        readonly head?: never;
        readonly patch?: never;
        readonly trace?: never;
    };
    readonly "/v1/public/spaces/{spaceId}/boards/{boardId}/item-groups/{itemGroupId}/archive": {
        readonly parameters: {
            readonly query?: never;
            readonly header?: never;
            readonly path?: never;
            readonly cookie?: never;
        };
        readonly get?: never;
        readonly put: operations["archiveItemGroup"];
        readonly post?: never;
        readonly delete?: never;
        readonly options?: never;
        readonly head?: never;
        readonly patch?: never;
        readonly trace?: never;
    };
    readonly "/v1/public/spaces/{spaceId}/boards/{boardId}/items": {
        readonly parameters: {
            readonly query?: never;
            readonly header?: never;
            readonly path?: never;
            readonly cookie?: never;
        };
        readonly get: operations["listItems"];
        readonly put?: never;
        readonly post: operations["createItem"];
        readonly delete?: never;
        readonly options?: never;
        readonly head?: never;
        readonly patch?: never;
        readonly trace?: never;
    };
    readonly "/v1/public/spaces/{spaceId}/boards/{boardId}/items/{itemId}": {
        readonly parameters: {
            readonly query?: never;
            readonly header?: never;
            readonly path?: never;
            readonly cookie?: never;
        };
        readonly get: operations["getItem"];
        readonly put?: never;
        readonly post?: never;
        readonly delete: operations["deleteItem"];
        readonly options?: never;
        readonly head?: never;
        readonly patch?: never;
        readonly trace?: never;
    };
    readonly "/v1/public/spaces/{spaceId}/boards/{boardId}/items/{itemId}/comments": {
        readonly parameters: {
            readonly query?: never;
            readonly header?: never;
            readonly path?: never;
            readonly cookie?: never;
        };
        readonly get: operations["listItemComments"];
        readonly put?: never;
        readonly post: operations["createItemComment"];
        readonly delete?: never;
        readonly options?: never;
        readonly head?: never;
        readonly patch?: never;
        readonly trace?: never;
    };
    readonly "/v1/public/spaces/{spaceId}/boards/{boardId}/items/{itemId}/comments/{itemCommentId}": {
        readonly parameters: {
            readonly query?: never;
            readonly header?: never;
            readonly path?: never;
            readonly cookie?: never;
        };
        readonly get?: never;
        readonly put: operations["updateItemComment"];
        readonly post?: never;
        readonly delete: operations["deleteItemComment"];
        readonly options?: never;
        readonly head?: never;
        readonly patch?: never;
        readonly trace?: never;
    };
    readonly "/v1/public/spaces/{spaceId}/boards/{boardId}/items/{itemId}/comments/{itemCommentId}/reactions": {
        readonly parameters: {
            readonly query?: never;
            readonly header?: never;
            readonly path?: never;
            readonly cookie?: never;
        };
        readonly get?: never;
        readonly put: operations["replaceCommentReactions"];
        readonly post?: never;
        readonly delete?: never;
        readonly options?: never;
        readonly head?: never;
        readonly patch?: never;
        readonly trace?: never;
    };
    readonly "/v1/public/spaces/{spaceId}/boards/{boardId}/items/{itemId}/fields": {
        readonly parameters: {
            readonly query?: never;
            readonly header?: never;
            readonly path?: never;
            readonly cookie?: never;
        };
        readonly get?: never;
        readonly put?: never;
        readonly post?: never;
        readonly delete?: never;
        readonly options?: never;
        readonly head?: never;
        readonly patch: operations["updateItemFields"];
        readonly trace?: never;
    };
    readonly "/v1/public/spaces/{spaceId}/boards/{boardId}/items/{itemId}/fields/{itemFieldKey}": {
        readonly parameters: {
            readonly query?: never;
            readonly header?: never;
            readonly path?: never;
            readonly cookie?: never;
        };
        readonly get?: never;
        readonly put?: never;
        readonly post?: never;
        readonly delete?: never;
        readonly options?: never;
        readonly head?: never;
        readonly patch: operations["updateItemField"];
        readonly trace?: never;
    };
    readonly "/v1/public/spaces/{spaceId}/boards/{boardId}/items/{itemId}/files": {
        readonly parameters: {
            readonly query?: never;
            readonly header?: never;
            readonly path?: never;
            readonly cookie?: never;
        };
        readonly get: operations["listItemFiles"];
        readonly put?: never;
        readonly post: operations["uploadItemFile"];
        readonly delete?: never;
        readonly options?: never;
        readonly head?: never;
        readonly patch?: never;
        readonly trace?: never;
    };
    readonly "/v1/public/spaces/{spaceId}/boards/{boardId}/items/{itemId}/files/{itemFileId}": {
        readonly parameters: {
            readonly query?: never;
            readonly header?: never;
            readonly path?: never;
            readonly cookie?: never;
        };
        readonly get: operations["getItemFile"];
        readonly put: operations["updateItemFile"];
        readonly post?: never;
        readonly delete: operations["deleteItemFile"];
        readonly options?: never;
        readonly head?: never;
        readonly patch?: never;
        readonly trace?: never;
    };
    readonly "/v1/public/spaces/{spaceId}/boards/{boardId}/items/{itemId}/files/{itemFileId}/download": {
        readonly parameters: {
            readonly query?: never;
            readonly header?: never;
            readonly path?: never;
            readonly cookie?: never;
        };
        readonly get: operations["getItemFileDownload"];
        readonly put?: never;
        readonly post?: never;
        readonly delete?: never;
        readonly options?: never;
        readonly head?: never;
        readonly patch?: never;
        readonly trace?: never;
    };
    readonly "/v1/public/spaces/{spaceId}/boards/{boardId}/items/{itemId}/group": {
        readonly parameters: {
            readonly query?: never;
            readonly header?: never;
            readonly path?: never;
            readonly cookie?: never;
        };
        readonly get?: never;
        readonly put?: never;
        readonly post?: never;
        readonly delete?: never;
        readonly options?: never;
        readonly head?: never;
        readonly patch: operations["moveItemToGroup"];
        readonly trace?: never;
    };
    readonly "/v1/public/spaces/{spaceId}/boards/{boardId}/items/{itemId}/sub-items": {
        readonly parameters: {
            readonly query?: never;
            readonly header?: never;
            readonly path?: never;
            readonly cookie?: never;
        };
        readonly get: operations["listSubitems"];
        readonly put?: never;
        readonly post?: never;
        readonly delete?: never;
        readonly options?: never;
        readonly head?: never;
        readonly patch?: never;
        readonly trace?: never;
    };
    readonly "/v1/public/spaces/{spaceId}/boards/{boardId}/items/{itemId}/subscriptions": {
        readonly parameters: {
            readonly query?: never;
            readonly header?: never;
            readonly path?: never;
            readonly cookie?: never;
        };
        readonly get: operations["getSubscriptions"];
        readonly put: operations["overrideSubscriptions"];
        readonly post?: never;
        readonly delete?: never;
        readonly options?: never;
        readonly head?: never;
        readonly patch?: never;
        readonly trace?: never;
    };
    readonly "/v1/public/teams": {
        readonly parameters: {
            readonly query?: never;
            readonly header?: never;
            readonly path?: never;
            readonly cookie?: never;
        };
        readonly get: operations["listTeams"];
        readonly put?: never;
        readonly post?: never;
        readonly delete?: never;
        readonly options?: never;
        readonly head?: never;
        readonly patch?: never;
        readonly trace?: never;
    };
    readonly "/v1/public/teams/{teamId}": {
        readonly parameters: {
            readonly query?: never;
            readonly header?: never;
            readonly path?: never;
            readonly cookie?: never;
        };
        readonly get: operations["getTeam"];
        readonly put?: never;
        readonly post?: never;
        readonly delete?: never;
        readonly options?: never;
        readonly head?: never;
        readonly patch?: never;
        readonly trace?: never;
    };
    readonly "/v1/public/users": {
        readonly parameters: {
            readonly query?: never;
            readonly header?: never;
            readonly path?: never;
            readonly cookie?: never;
        };
        readonly get: operations["listUsers"];
        readonly put?: never;
        readonly post?: never;
        readonly delete?: never;
        readonly options?: never;
        readonly head?: never;
        readonly patch?: never;
        readonly trace?: never;
    };
    readonly "/v1/public/users/me": {
        readonly parameters: {
            readonly query?: never;
            readonly header?: never;
            readonly path?: never;
            readonly cookie?: never;
        };
        readonly get: operations["getCurrentUser"];
        readonly put?: never;
        readonly post?: never;
        readonly delete?: never;
        readonly options?: never;
        readonly head?: never;
        readonly patch?: never;
        readonly trace?: never;
    };
}
export type webhooks = Record<string, never>;
export interface components {
    schemas: {
        readonly BoardDefaultValues: {
            readonly defaultAttributes?: {
                readonly [key: string]: unknown;
            };
            readonly groupId?: number;
            readonly subscribedTeamIds?: readonly number[];
            readonly subscribedUserIds?: readonly number[];
            readonly title?: string;
        };
        readonly BoardResponse: {
            readonly defaultBoard?: boolean | null;
            readonly defaultValues?: components["schemas"]["BoardDefaultValues"] | null;
            readonly description?: string | null;
            readonly editPermissionsMode?: "EVERYTHING" | "CONTENT" | "UPDATES";
            readonly fields?: readonly components["schemas"]["ItemAttributeDefinition"][];
            readonly folder?: components["schemas"]["FolderResponse"] | number | null;
            readonly groups?: readonly components["schemas"]["ItemGroupResponse"][];
            readonly id?: number;
            readonly kind?: "PUBLIC" | "PRIVATE";
            readonly ranking?: string;
            readonly space?: components["schemas"]["SpaceResponse"] | number;
            readonly template?: boolean;
            readonly title?: string;
        };
        readonly CommentRequest: {
            readonly repliesToId?: number;
            readonly text: string;
        };
        readonly CommentResponse: {
            readonly content?: string;
            readonly createdAt?: string;
            readonly createdBy?: number;
            readonly deleted?: boolean;
            readonly id?: number;
            readonly pinned?: boolean;
            readonly reactions?: readonly components["schemas"]["ReactionResponse"][];
            readonly replies?: readonly components["schemas"]["CommentResponse"][];
            readonly updatedAt?: string | null;
        };
        readonly DateTimeConfiguration: components["schemas"]["ItemAttributeConfiguration"] & {
            readonly alwaysKeepAddTimeOn?: boolean;
            readonly showCurrentYear?: boolean;
            readonly showDayOfTheWeek?: boolean;
            readonly showWeekNumbers?: boolean;
        };
        readonly DependencyConfiguration: components["schemas"]["ItemAttributeConfiguration"] & {
            readonly linkedAttributeKey?: string;
            readonly mode?: "NONE" | "FLEXIBLE" | "STRICT";
        };
        readonly FieldValueChangeRequest: {
            readonly value?: unknown;
        };
        readonly FolderResponse: {
            readonly id?: number;
            readonly ranking?: string;
            readonly title?: string;
        };
        readonly ItemAttributeConfiguration: unknown;
        readonly ItemAttributeDefinition: {
            readonly description?: string | null;
            readonly id?: number;
            readonly key?: string;
            readonly name?: string;
        } & ({
            readonly configuration?: components["schemas"]["NoConfiguration"];
            readonly type: "STRING";
        } | {
            readonly configuration?: components["schemas"]["NumberConfiguration"];
            readonly type: "NUMBER";
        } | {
            readonly configuration?: components["schemas"]["DateTimeConfiguration"];
            readonly type: "DATE_TIME";
        } | {
            readonly configuration?: components["schemas"]["StatusConfiguration"];
            readonly type: "STATUS";
        } | {
            readonly configuration?: components["schemas"]["TagConfiguration"];
            readonly type: "TAG";
        } | {
            readonly configuration?: components["schemas"]["PersonConfiguration"];
            readonly type: "PERSON";
        } | {
            readonly configuration?: components["schemas"]["TimelineConfiguration"];
            readonly type: "TIMELINE";
        } | {
            readonly configuration?: components["schemas"]["NoConfiguration"];
            readonly type: "RICH_TEXT";
        } | {
            readonly configuration?: components["schemas"]["NoConfiguration"];
            readonly type: "LINK";
        } | {
            readonly configuration?: components["schemas"]["DependencyConfiguration"];
            readonly type: "DEPENDENCY";
        } | {
            readonly configuration?: unknown;
            readonly type: `${string & {
                readonly __unknownAttributeType: unique symbol;
            }}`;
        });
        readonly ItemCreateRequest: {
            readonly fields?: {
                readonly [key: string]: unknown;
            };
            readonly groupId?: number;
            readonly groupTitle?: string;
            readonly parentId?: number;
            readonly subscribedTeamIds?: readonly number[];
            readonly subscribedUserIds?: readonly number[];
            readonly title?: string;
        };
        readonly ItemFieldResponse: {
            readonly key?: string;
            readonly title?: string;
            readonly type?: "STRING" | "NUMBER" | "DATE_TIME" | "STATUS" | "TAG" | "PERSON" | "RICH_TEXT" | "TIMELINE" | "LINK" | "DEPENDENCY";
            readonly value?: unknown;
        };
        readonly ItemFileDownloadResponse: {
            readonly expiresInSeconds?: number;
            readonly url?: string;
        };
        readonly ItemFileResponse: {
            readonly createdAt?: string;
            readonly description?: string | null;
            readonly extension?: string;
            readonly fileType?: string;
            readonly id?: number;
            readonly name?: string;
            readonly size?: number;
            readonly uploadedBy?: number;
        };
        readonly ItemFileUpdateRequest: {
            readonly description?: string;
            readonly name: string;
        };
        readonly ItemGroupCreateRequest: {
            readonly color: string;
            readonly ranking?: string;
            readonly title: string;
        };
        readonly ItemGroupResponse: {
            readonly color?: string;
            readonly id?: number;
            readonly ranking?: string;
            readonly title?: string;
        };
        readonly ItemGroupUpdateRequest: {
            readonly color: string;
            readonly ranking: string;
            readonly title: string;
        };
        readonly ItemMoveToGroupRequest: {
            readonly itemGroupId: number;
        };
        readonly ItemResponse: {
            readonly archived?: boolean;
            readonly board?: components["schemas"]["BoardResponse"] | number;
            readonly commentCount?: number;
            readonly createdAt?: string;
            readonly createdBy?: components["schemas"]["ShortUserResponse"] | number;
            readonly deleted?: boolean | null;
            readonly deletedAt?: string | null;
            readonly fields?: readonly components["schemas"]["ItemFieldResponse"][];
            readonly fileCount?: number;
            readonly group?: components["schemas"]["ItemGroupResponse"] | number;
            readonly id?: number;
            readonly parent?: components["schemas"]["ItemResponse"] | number | null;
            readonly ranking?: string;
            readonly space?: components["schemas"]["SpaceResponse"] | number;
            readonly subitems?: readonly components["schemas"]["ItemResponse"][] | null;
            readonly subscribedTeams?: readonly (components["schemas"]["TeamShortResponse"] | number)[] | null;
            readonly subscribedUsers?: readonly (components["schemas"]["ShortUserResponse"] | number)[] | null;
            readonly title?: string;
        };
        readonly ItemSubscriptionRequest: {
            readonly teamIds?: readonly number[];
            readonly userIds?: readonly number[];
        };
        readonly ItemSubscriptionResponse: {
            readonly teams?: readonly components["schemas"]["TeamShortResponse"][];
            readonly users?: readonly components["schemas"]["ShortUserResponse"][];
        };
        readonly NoConfiguration: components["schemas"]["ItemAttributeConfiguration"];
        readonly NumberConfiguration: components["schemas"]["ItemAttributeConfiguration"] & {
            readonly alignment?: "LEFT" | "RIGHT" | "CENTER" | "NONE";
            readonly customUnitValue?: string | null;
            readonly unit?: "DOLLAR" | "EURO" | "POUND" | "PERCENTAGE" | "CUSTOM_UNIT" | "NONE";
            readonly unitAlignment?: "LEFT" | "RIGHT";
        };
        readonly PersonConfiguration: components["schemas"]["ItemAttributeConfiguration"] & {
            readonly limit?: "ONE" | "TWO" | "THREE" | "UNLIMITED";
        };
        readonly PlakyErrorResponse: components["schemas"]["PlakyValidationError"] | components["schemas"]["PlakyLegacyError"] | components["schemas"]["PlakyProblemDetails"] | {
            readonly [key: string]: unknown;
        };
        readonly PlakyLegacyError: {
            readonly error?: string;
            readonly message?: string;
        } & {
            readonly [key: string]: unknown;
        };
        readonly PlakyProblemDetails: {
            readonly detail?: string;
            readonly instance?: string;
            readonly status?: number;
            readonly title?: string;
            readonly type?: string;
        } & {
            readonly [key: string]: unknown;
        };
        readonly PlakyValidationError: {
            readonly errorCode?: number;
            readonly errorLabel?: string;
            readonly violations?: readonly components["schemas"]["Violation"][];
        } & {
            readonly [key: string]: unknown;
        };
        readonly PublicPagedResponseV1BoardResponse: {
            readonly data: readonly components["schemas"]["BoardResponse"][];
            readonly hasMore: boolean;
        };
        readonly PublicPagedResponseV1ItemGroupResponse: {
            readonly data: readonly components["schemas"]["ItemGroupResponse"][];
            readonly hasMore: boolean;
        };
        readonly PublicPagedResponseV1ItemResponse: {
            readonly data: readonly components["schemas"]["ItemResponse"][];
            readonly hasMore: boolean;
        };
        readonly PublicPagedResponseV1SpaceResponse: {
            readonly data: readonly components["schemas"]["SpaceResponse"][];
            readonly hasMore: boolean;
        };
        readonly PublicPagedResponseV1TeamResponse: {
            readonly data: readonly components["schemas"]["TeamResponse"][];
            readonly hasMore: boolean;
        };
        readonly PublicPagedResponseV1UserResponse: {
            readonly data: readonly components["schemas"]["UserResponse"][];
            readonly hasMore: boolean;
        };
        readonly Reaction: {
            readonly value: string;
        };
        readonly ReactionDetails: {
            readonly reactedAt?: string;
            readonly userId?: number;
        };
        readonly ReactionPutRequest: {
            readonly reactions: readonly components["schemas"]["Reaction"][];
        };
        readonly ReactionPutResponse: {
            readonly reactions?: {
                readonly [key: string]: readonly components["schemas"]["ReactionResponseNoCode"][];
            };
        };
        readonly ReactionResponse: {
            readonly reactedUsers?: readonly components["schemas"]["ReactionDetails"][];
            readonly reactionCode?: string;
        };
        readonly ReactionResponseNoCode: {
            readonly createdAt?: string;
            readonly createdById?: number;
        };
        readonly ShortUserResponse: {
            readonly email?: string;
            readonly id?: number;
            readonly name?: string;
            readonly type?: "OWNER" | "ADMIN" | "MEMBER" | "VIEWER";
        };
        readonly SpaceResponse: {
            readonly boards?: readonly components["schemas"]["BoardResponse"][];
            readonly defaultSpace?: boolean;
            readonly description?: string;
            readonly iconUrl?: string | null;
            readonly id?: number;
            readonly kind?: "OPEN" | "CLOSED";
            readonly title?: string;
        };
        readonly StatusConfiguration: components["schemas"]["ItemAttributeConfiguration"] & {
            readonly defaultValue?: string;
            readonly values?: readonly components["schemas"]["StatusLabelDefinition"][];
        };
        readonly StatusLabelDefinition: {
            readonly color?: string;
            readonly isFinal?: boolean;
            readonly key?: string;
            readonly title?: string;
        };
        readonly TagConfiguration: components["schemas"]["ItemAttributeConfiguration"] & {
            readonly values?: readonly components["schemas"]["TagLabelDefinition"][];
        };
        readonly TagLabelDefinition: {
            readonly color?: string;
            readonly key?: string;
            readonly title?: string;
        };
        readonly TeamResponse: {
            readonly allUsersTeam?: boolean;
            readonly iconUrl?: string | null;
            readonly id?: number;
            readonly members?: readonly number[];
            readonly title?: string;
        };
        readonly TeamShortResponse: {
            readonly allUsersTeam?: boolean;
            readonly id?: number;
            readonly title?: string;
        };
        readonly TimelineConfiguration: components["schemas"]["ItemAttributeConfiguration"] & {
            readonly showCurrentYear?: boolean;
            readonly showTime?: boolean;
        };
        readonly UserDetails: {
            readonly birthDay?: string | null;
            readonly customFields?: readonly unknown[];
            readonly location?: string | null;
            readonly mobilePhone?: string | null;
            readonly phone?: string | null;
            readonly title?: string | null;
            readonly workAnniversary?: string | null;
        };
        readonly UserResponse: {
            readonly details?: components["schemas"]["UserDetails"];
            readonly email?: string;
            readonly id?: number;
            readonly name?: string;
            readonly photoUrl?: string;
            readonly status?: "ACTIVE" | "INACTIVE" | "PENDING";
            readonly type?: "OWNER" | "ADMIN" | "MEMBER" | "VIEWER";
        };
        readonly ValidationErrorResponse: {
            readonly errorCode?: number;
            readonly errorLabel?: string;
            readonly violations?: readonly components["schemas"]["Violation"][];
        };
        readonly Violation: {
            readonly fieldName?: string;
            readonly message?: string;
        };
    };
    responses: never;
    parameters: never;
    requestBodies: never;
    headers: never;
    pathItems: never;
}
export type $defs = Record<string, never>;
export interface operations {
    readonly listSpaces: {
        readonly parameters: {
            readonly query?: {
                readonly expand?: readonly "board"[];
                readonly page?: number;
                readonly pageSize?: number;
            };
            readonly header?: never;
            readonly path?: never;
            readonly cookie?: never;
        };
        readonly requestBody?: never;
        readonly responses: {
            readonly 200: {
                headers: {
                    readonly [name: string]: unknown;
                };
                content: {
                    readonly "application/json": components["schemas"]["PublicPagedResponseV1SpaceResponse"];
                };
            };
        };
    };
    readonly getSpace: {
        readonly parameters: {
            readonly query?: {
                readonly expand?: readonly "board"[];
            };
            readonly header?: never;
            readonly path: {
                readonly spaceId: number;
            };
            readonly cookie?: never;
        };
        readonly requestBody?: never;
        readonly responses: {
            readonly 200: {
                headers: {
                    readonly [name: string]: unknown;
                };
                content: {
                    readonly "application/json": components["schemas"]["SpaceResponse"];
                };
            };
        };
    };
    readonly listBoards: {
        readonly parameters: {
            readonly query?: {
                readonly page?: number;
                readonly pageSize?: number;
            };
            readonly header?: never;
            readonly path: {
                readonly spaceId: number;
            };
            readonly cookie?: never;
        };
        readonly requestBody?: never;
        readonly responses: {
            readonly 200: {
                headers: {
                    readonly [name: string]: unknown;
                };
                content: {
                    readonly "application/json": components["schemas"]["PublicPagedResponseV1BoardResponse"];
                };
            };
        };
    };
    readonly getBoard: {
        readonly parameters: {
            readonly query?: never;
            readonly header?: never;
            readonly path: {
                readonly boardId: number;
                readonly spaceId: number;
            };
            readonly cookie?: never;
        };
        readonly requestBody?: never;
        readonly responses: {
            readonly 200: {
                headers: {
                    readonly [name: string]: unknown;
                };
                content: {
                    readonly "application/json": components["schemas"]["BoardResponse"];
                };
            };
        };
    };
    readonly listItemGroups: {
        readonly parameters: {
            readonly query?: {
                readonly page?: number;
                readonly pageSize?: number;
            };
            readonly header?: never;
            readonly path: {
                readonly boardId: number;
                readonly spaceId: number;
            };
            readonly cookie?: never;
        };
        readonly requestBody?: never;
        readonly responses: {
            readonly 200: {
                headers: {
                    readonly [name: string]: unknown;
                };
                content: {
                    readonly "application/json": components["schemas"]["PublicPagedResponseV1ItemGroupResponse"];
                };
            };
        };
    };
    readonly createItemGroup: {
        readonly parameters: {
            readonly query?: never;
            readonly header?: never;
            readonly path: {
                readonly boardId: number;
                readonly spaceId: number;
            };
            readonly cookie?: never;
        };
        readonly requestBody: {
            readonly content: {
                readonly "application/json": components["schemas"]["ItemGroupCreateRequest"];
            };
        };
        readonly responses: {
            readonly 201: {
                headers: {
                    readonly [name: string]: unknown;
                };
                content: {
                    readonly "application/json": components["schemas"]["ItemGroupResponse"];
                };
            };
        };
    };
    readonly getItemGroup: {
        readonly parameters: {
            readonly query?: never;
            readonly header?: never;
            readonly path: {
                readonly boardId: number;
                readonly itemGroupId: number;
                readonly spaceId: number;
            };
            readonly cookie?: never;
        };
        readonly requestBody?: never;
        readonly responses: {
            readonly 200: {
                headers: {
                    readonly [name: string]: unknown;
                };
                content: {
                    readonly "application/json": components["schemas"]["ItemGroupResponse"];
                };
            };
        };
    };
    readonly updateItemGroup: {
        readonly parameters: {
            readonly query?: never;
            readonly header?: never;
            readonly path: {
                readonly boardId: number;
                readonly itemGroupId: number;
                readonly spaceId: number;
            };
            readonly cookie?: never;
        };
        readonly requestBody: {
            readonly content: {
                readonly "application/json": components["schemas"]["ItemGroupUpdateRequest"];
            };
        };
        readonly responses: {
            readonly 200: {
                headers: {
                    readonly [name: string]: unknown;
                };
                content: {
                    readonly "application/json": components["schemas"]["ItemGroupResponse"];
                };
            };
        };
    };
    readonly deleteItemGroup: {
        readonly parameters: {
            readonly query?: never;
            readonly header?: never;
            readonly path: {
                readonly boardId: number;
                readonly itemGroupId: number;
                readonly spaceId: number;
            };
            readonly cookie?: never;
        };
        readonly requestBody?: never;
        readonly responses: {
            readonly 200: {
                headers: {
                    readonly [name: string]: unknown;
                };
                content?: never;
            };
        };
    };
    readonly archiveItemGroup: {
        readonly parameters: {
            readonly query?: never;
            readonly header?: never;
            readonly path: {
                readonly boardId: number;
                readonly itemGroupId: number;
                readonly spaceId: number;
            };
            readonly cookie?: never;
        };
        readonly requestBody?: never;
        readonly responses: {
            readonly 200: {
                headers: {
                    readonly [name: string]: unknown;
                };
                content?: never;
            };
        };
    };
    readonly listItems: {
        readonly parameters: {
            readonly query?: {
                readonly boardViewId?: number;
                readonly expand?: readonly ("space" | "board" | "group" | "createdBy" | "parent" | "subscriptions" | "fields")[];
                readonly page?: number;
                readonly pageSize?: number;
                readonly parentId?: number;
                readonly subitemsBehaviour?: "INCLUDE" | "EXCLUDE" | "EMBED";
            };
            readonly header?: never;
            readonly path: {
                readonly boardId: number;
                readonly spaceId: number;
            };
            readonly cookie?: never;
        };
        readonly requestBody?: never;
        readonly responses: {
            readonly 200: {
                headers: {
                    readonly [name: string]: unknown;
                };
                content: {
                    readonly "application/json": components["schemas"]["PublicPagedResponseV1ItemResponse"];
                };
            };
        };
    };
    readonly createItem: {
        readonly parameters: {
            readonly query?: never;
            readonly header?: never;
            readonly path: {
                readonly boardId: number;
                readonly spaceId: number;
            };
            readonly cookie?: never;
        };
        readonly requestBody: {
            readonly content: {
                readonly "application/json": components["schemas"]["ItemCreateRequest"];
            };
        };
        readonly responses: {
            readonly 201: {
                headers: {
                    readonly [name: string]: unknown;
                };
                content: {
                    readonly "application/json": components["schemas"]["ItemResponse"];
                };
            };
        };
    };
    readonly getItem: {
        readonly parameters: {
            readonly query?: {
                readonly expand?: readonly ("space" | "board" | "group" | "createdBy" | "parent" | "subscriptions" | "fields")[];
            };
            readonly header?: never;
            readonly path: {
                readonly boardId: number;
                readonly itemId: number;
                readonly spaceId: number;
            };
            readonly cookie?: never;
        };
        readonly requestBody?: never;
        readonly responses: {
            readonly 200: {
                headers: {
                    readonly [name: string]: unknown;
                };
                content: {
                    readonly "application/json": components["schemas"]["ItemResponse"];
                };
            };
        };
    };
    readonly deleteItem: {
        readonly parameters: {
            readonly query?: never;
            readonly header?: never;
            readonly path: {
                readonly boardId: number;
                readonly itemId: number;
                readonly spaceId: number;
            };
            readonly cookie?: never;
        };
        readonly requestBody?: never;
        readonly responses: {
            readonly 200: {
                headers: {
                    readonly [name: string]: unknown;
                };
                content?: never;
            };
        };
    };
    readonly listItemComments: {
        readonly parameters: {
            readonly query?: never;
            readonly header?: never;
            readonly path: {
                readonly boardId: number;
                readonly itemId: number;
                readonly spaceId: number;
            };
            readonly cookie?: never;
        };
        readonly requestBody?: never;
        readonly responses: {
            readonly 200: {
                headers: {
                    readonly [name: string]: unknown;
                };
                content: {
                    readonly "application/json": readonly components["schemas"]["CommentResponse"][];
                };
            };
        };
    };
    readonly createItemComment: {
        readonly parameters: {
            readonly query?: never;
            readonly header?: never;
            readonly path: {
                readonly boardId: number;
                readonly itemId: number;
                readonly spaceId: number;
            };
            readonly cookie?: never;
        };
        readonly requestBody: {
            readonly content: {
                readonly "application/json": components["schemas"]["CommentRequest"];
            };
        };
        readonly responses: {
            readonly 200: {
                headers: {
                    readonly [name: string]: unknown;
                };
                content: {
                    readonly "application/json": components["schemas"]["CommentResponse"];
                };
            };
        };
    };
    readonly updateItemComment: {
        readonly parameters: {
            readonly query?: never;
            readonly header?: never;
            readonly path: {
                readonly boardId: number;
                readonly itemCommentId: number;
                readonly itemId: number;
                readonly spaceId: number;
            };
            readonly cookie?: never;
        };
        readonly requestBody: {
            readonly content: {
                readonly "application/json": components["schemas"]["CommentRequest"];
            };
        };
        readonly responses: {
            readonly 200: {
                headers: {
                    readonly [name: string]: unknown;
                };
                content: {
                    readonly "application/json": components["schemas"]["CommentResponse"];
                };
            };
        };
    };
    readonly deleteItemComment: {
        readonly parameters: {
            readonly query?: never;
            readonly header?: never;
            readonly path: {
                readonly boardId: number;
                readonly itemCommentId: number;
                readonly itemId: number;
                readonly spaceId: number;
            };
            readonly cookie?: never;
        };
        readonly requestBody?: never;
        readonly responses: {
            readonly 200: {
                headers: {
                    readonly [name: string]: unknown;
                };
                content?: never;
            };
        };
    };
    readonly replaceCommentReactions: {
        readonly parameters: {
            readonly query?: never;
            readonly header?: never;
            readonly path: {
                readonly boardId: number;
                readonly itemCommentId: number;
                readonly itemId: number;
                readonly spaceId: number;
            };
            readonly cookie?: never;
        };
        readonly requestBody: {
            readonly content: {
                readonly "application/json": components["schemas"]["ReactionPutRequest"];
            };
        };
        readonly responses: {
            readonly 200: {
                headers: {
                    readonly [name: string]: unknown;
                };
                content: {
                    readonly "application/json": components["schemas"]["ReactionPutResponse"];
                };
            };
        };
    };
    readonly updateItemFields: {
        readonly parameters: {
            readonly query?: never;
            readonly header?: never;
            readonly path: {
                readonly boardId: number;
                readonly itemId: number;
                readonly spaceId: number;
            };
            readonly cookie?: never;
        };
        readonly requestBody: {
            readonly content: {
                readonly "application/json": {
                    readonly [key: string]: unknown;
                };
            };
        };
        readonly responses: {
            readonly 200: {
                headers: {
                    readonly [name: string]: unknown;
                };
                content: {
                    readonly "application/json": components["schemas"]["ItemResponse"];
                };
            };
        };
    };
    readonly updateItemField: {
        readonly parameters: {
            readonly query?: never;
            readonly header?: never;
            readonly path: {
                readonly boardId: number;
                readonly itemFieldKey: string;
                readonly itemId: number;
                readonly spaceId: number;
            };
            readonly cookie?: never;
        };
        readonly requestBody: {
            readonly content: {
                readonly "application/json": components["schemas"]["FieldValueChangeRequest"];
            };
        };
        readonly responses: {
            readonly 200: {
                headers: {
                    readonly [name: string]: unknown;
                };
                content: {
                    readonly "application/json": components["schemas"]["ItemResponse"];
                };
            };
        };
    };
    readonly listItemFiles: {
        readonly parameters: {
            readonly query?: never;
            readonly header?: never;
            readonly path: {
                readonly boardId: number;
                readonly itemId: number;
                readonly spaceId: number;
            };
            readonly cookie?: never;
        };
        readonly requestBody?: never;
        readonly responses: {
            readonly 200: {
                headers: {
                    readonly [name: string]: unknown;
                };
                content: {
                    readonly "application/json": readonly components["schemas"]["ItemFileResponse"][];
                };
            };
        };
    };
    readonly uploadItemFile: {
        readonly parameters: {
            readonly query?: never;
            readonly header?: never;
            readonly path: {
                readonly boardId: number;
                readonly itemId: number;
                readonly spaceId: number;
            };
            readonly cookie?: never;
        };
        readonly requestBody: {
            readonly content: {
                readonly "multipart/form-data": {
                    readonly file: string;
                };
            };
        };
        readonly responses: {
            readonly 201: {
                headers: {
                    readonly [name: string]: unknown;
                };
                content: {
                    readonly "application/json": components["schemas"]["ItemFileResponse"];
                };
            };
        };
    };
    readonly getItemFile: {
        readonly parameters: {
            readonly query?: never;
            readonly header?: never;
            readonly path: {
                readonly boardId: number;
                readonly itemFileId: number;
                readonly itemId: number;
                readonly spaceId: number;
            };
            readonly cookie?: never;
        };
        readonly requestBody?: never;
        readonly responses: {
            readonly 200: {
                headers: {
                    readonly [name: string]: unknown;
                };
                content: {
                    readonly "application/json": components["schemas"]["ItemFileResponse"];
                };
            };
        };
    };
    readonly updateItemFile: {
        readonly parameters: {
            readonly query?: never;
            readonly header?: never;
            readonly path: {
                readonly boardId: number;
                readonly itemFileId: number;
                readonly itemId: number;
                readonly spaceId: number;
            };
            readonly cookie?: never;
        };
        readonly requestBody: {
            readonly content: {
                readonly "application/json": components["schemas"]["ItemFileUpdateRequest"];
            };
        };
        readonly responses: {
            readonly 200: {
                headers: {
                    readonly [name: string]: unknown;
                };
                content: {
                    readonly "application/json": components["schemas"]["ItemFileResponse"];
                };
            };
        };
    };
    readonly deleteItemFile: {
        readonly parameters: {
            readonly query?: never;
            readonly header?: never;
            readonly path: {
                readonly boardId: number;
                readonly itemFileId: number;
                readonly itemId: number;
                readonly spaceId: number;
            };
            readonly cookie?: never;
        };
        readonly requestBody?: never;
        readonly responses: {
            readonly 200: {
                headers: {
                    readonly [name: string]: unknown;
                };
                content?: never;
            };
        };
    };
    readonly getItemFileDownload: {
        readonly parameters: {
            readonly query?: never;
            readonly header?: never;
            readonly path: {
                readonly boardId: number;
                readonly itemFileId: number;
                readonly itemId: number;
                readonly spaceId: number;
            };
            readonly cookie?: never;
        };
        readonly requestBody?: never;
        readonly responses: {
            readonly 200: {
                headers: {
                    readonly [name: string]: unknown;
                };
                content: {
                    readonly "application/json": components["schemas"]["ItemFileDownloadResponse"];
                };
            };
        };
    };
    readonly moveItemToGroup: {
        readonly parameters: {
            readonly query?: never;
            readonly header?: never;
            readonly path: {
                readonly boardId: number;
                readonly itemId: number;
                readonly spaceId: number;
            };
            readonly cookie?: never;
        };
        readonly requestBody: {
            readonly content: {
                readonly "application/json": components["schemas"]["ItemMoveToGroupRequest"];
            };
        };
        readonly responses: {
            readonly 200: {
                headers: {
                    readonly [name: string]: unknown;
                };
                content: {
                    readonly "application/json": components["schemas"]["ItemResponse"];
                };
            };
        };
    };
    readonly listSubitems: {
        readonly parameters: {
            readonly query?: {
                readonly expand?: readonly ("space" | "board" | "group" | "createdBy" | "parent" | "subscriptions" | "fields")[];
                readonly page?: number;
                readonly pageSize?: number;
            };
            readonly header?: never;
            readonly path: {
                readonly boardId: number;
                readonly itemId: number;
                readonly spaceId: number;
            };
            readonly cookie?: never;
        };
        readonly requestBody?: never;
        readonly responses: {
            readonly 200: {
                headers: {
                    readonly [name: string]: unknown;
                };
                content: {
                    readonly "application/json": components["schemas"]["PublicPagedResponseV1ItemResponse"];
                };
            };
        };
    };
    readonly getSubscriptions: {
        readonly parameters: {
            readonly query?: never;
            readonly header?: never;
            readonly path: {
                readonly boardId: number;
                readonly itemId: number;
                readonly spaceId: number;
            };
            readonly cookie?: never;
        };
        readonly requestBody?: never;
        readonly responses: {
            readonly 200: {
                headers: {
                    readonly [name: string]: unknown;
                };
                content: {
                    readonly "application/json": components["schemas"]["ItemSubscriptionResponse"];
                };
            };
        };
    };
    readonly overrideSubscriptions: {
        readonly parameters: {
            readonly query?: never;
            readonly header?: never;
            readonly path: {
                readonly boardId: number;
                readonly itemId: number;
                readonly spaceId: number;
            };
            readonly cookie?: never;
        };
        readonly requestBody: {
            readonly content: {
                readonly "application/json": components["schemas"]["ItemSubscriptionRequest"];
            };
        };
        readonly responses: {
            readonly 200: {
                headers: {
                    readonly [name: string]: unknown;
                };
                content?: never;
            };
        };
    };
    readonly listTeams: {
        readonly parameters: {
            readonly query?: {
                readonly page?: number;
                readonly pageSize?: number;
            };
            readonly header?: never;
            readonly path?: never;
            readonly cookie?: never;
        };
        readonly requestBody?: never;
        readonly responses: {
            readonly 200: {
                headers: {
                    readonly [name: string]: unknown;
                };
                content: {
                    readonly "application/json": components["schemas"]["PublicPagedResponseV1TeamResponse"];
                };
            };
        };
    };
    readonly getTeam: {
        readonly parameters: {
            readonly query?: never;
            readonly header?: never;
            readonly path: {
                readonly teamId: number;
            };
            readonly cookie?: never;
        };
        readonly requestBody?: never;
        readonly responses: {
            readonly 200: {
                headers: {
                    readonly [name: string]: unknown;
                };
                content: {
                    readonly "application/json": components["schemas"]["TeamResponse"];
                };
            };
        };
    };
    readonly listUsers: {
        readonly parameters: {
            readonly query?: {
                readonly emails?: readonly string[];
                readonly page?: number;
                readonly pageSize?: number;
                readonly status?: "ACTIVE" | "PENDING" | "INACTIVE";
                readonly type?: "OWNER" | "ADMIN" | "MEMBER" | "VIEWER";
            };
            readonly header?: never;
            readonly path?: never;
            readonly cookie?: never;
        };
        readonly requestBody?: never;
        readonly responses: {
            readonly 200: {
                headers: {
                    readonly [name: string]: unknown;
                };
                content: {
                    readonly "application/json": components["schemas"]["PublicPagedResponseV1UserResponse"];
                };
            };
        };
    };
    readonly getCurrentUser: {
        readonly parameters: {
            readonly query?: never;
            readonly header?: never;
            readonly path?: never;
            readonly cookie?: never;
        };
        readonly requestBody?: never;
        readonly responses: {
            readonly 200: {
                headers: {
                    readonly [name: string]: unknown;
                };
                content: {
                    readonly "application/json": components["schemas"]["UserResponse"];
                };
            };
        };
    };
}
